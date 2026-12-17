//! Terminal session 的读侧快照、增量等待与列表语义。

use super::*;
use crate::terminal::outcome::FinishedCommand;

impl TerminalSessionManager {
    pub async fn read(&self, shell_id: &str) -> Result<TerminalReadResult, SecurityError> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        let mut state = entry.shared.state.lock().await;
        state.touch();
        let (tail, dropped) = tail_bytes(&state.buffer, READ_TAIL_MAX_BYTES);
        Ok(TerminalReadResult {
            shell_id: shell_id.to_string(),
            status: state.status,
            exit_code: state.exit_code,
            output: terminal_text_for_agent(tail),
            cursor: state.cursor,
            truncated: dropped || state.buffer.len() < state.cursor as usize,
        })
    }

    pub async fn read_chunk(
        &self,
        shell_id: &str,
        from_cursor: u64,
    ) -> Result<TerminalChunk, SecurityError> {
        let shared = self.current_shared(shell_id).await?;
        Ok(snapshot(&shared, shell_id, from_cursor).await)
    }

    pub async fn wait_chunk(
        &self,
        shell_id: &str,
        from_cursor: u64,
        timeout_ms: u64,
    ) -> Result<TerminalChunk, SecurityError> {
        let shared = self.current_shared(shell_id).await?;
        Ok(wait_chunk_output(&shared, shell_id, from_cursor, timeout_ms).await)
    }

    pub async fn list(&self) -> Vec<TerminalSessionInfo> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let mut output = Vec::with_capacity(sessions.len());
        for (id, entry) in sessions.iter() {
            if entry.scope == scope {
                let thread_id = entry.agent_thread_id.as_deref();
                output.push(snapshot_info(id, &entry.shared, thread_id).await);
            }
        }
        output.sort_by_key(|item| item.created_at_ms);
        output
    }

    pub async fn wait(
        &self,
        shell_id: &str,
        timeout_secs: u64,
        pattern: Option<&str>,
        from_cursor: u64,
    ) -> Result<TerminalWaitResult, SecurityError> {
        self.wait_until(
            shell_id,
            timeout_secs,
            pattern,
            from_cursor,
            TerminalWaitUntil::Output,
        )
        .await
    }

    pub async fn wait_until(
        &self,
        shell_id: &str,
        timeout_secs: u64,
        pattern: Option<&str>,
        from_cursor: u64,
        until: TerminalWaitUntil,
    ) -> Result<TerminalWaitResult, SecurityError> {
        self.wait_watching(shell_id, timeout_secs, pattern, from_cursor, until, false)
            .await
    }

    /// 同 [`Self::wait_until`]；`wake_on_failure` 时新输出里出现失败迹象也提前返回（进程不动，
    /// 门槛见 `outcome::wait_failure`）。只有 sidecar 的后台等待传 true。
    pub async fn wait_watching(
        &self,
        shell_id: &str,
        timeout_secs: u64,
        pattern: Option<&str>,
        from_cursor: u64,
        until: TerminalWaitUntil,
        wake_on_failure: bool,
    ) -> Result<TerminalWaitResult, SecurityError> {
        let scope = self.account_scope.snapshot();
        let shared = {
            let sessions = self.sessions.lock().await;
            let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
            ensure_current_scope(entry, &scope, shell_id)?;
            entry.shared.clone()
        };
        let supported = shared.command_markers;
        let has_pattern = pattern.is_some_and(|value| !value.is_empty());

        let deadline =
            Instant::now() + Duration::from_secs(timeout_secs.clamp(1, WAIT_MAX_TIMEOUT_SECS));
        loop {
            let notified = shared.notify.notified();
            let eval = evaluate_wait(&shared, from_cursor, pattern, wake_on_failure).await;
            let (status, cursor, matched) = (eval.status, eval.cursor, eval.matched);
            // 每一拍都刷新活动：有人在等的会话不算空闲。
            let (command_done, command_exit_code) = {
                let mut state = shared.state.lock().await;
                state.touch();
                (state.command_finished(), state.finished_command_exit_code())
            };
            let completed = status.is_terminal();
            let output_ready = match until {
                // 命中 pattern 也算到点（如构建中途报错）；识别不了命令结束时只能靠 pattern。
                TerminalWaitUntil::CommandDone => {
                    command_done || (has_pattern && matched) || (!supported && !has_pattern)
                }
                // 命令已回到提示符时 pattern 不会再出现（多半写成了正则，或结束标记早被读走）。
                // 不带 pattern 的 output 模式不在此提前返回：focus 监视用户终端时靠它阻塞轮询。
                TerminalWaitUntil::Output if has_pattern => matched || command_done,
                TerminalWaitUntil::Output => cursor > from_cursor,
            };
            let timed_out = deadline.saturating_duration_since(Instant::now()).is_zero();
            let failed = eval.failure_line.is_some();
            if completed || output_ready || failed || timed_out {
                return Ok(TerminalWaitResult {
                    shell_id: shell_id.to_string(),
                    status,
                    exit_code: eval.exit_code,
                    output_delta: eval.delta,
                    cursor,
                    completed,
                    matched,
                    command_done,
                    command_exit_code,
                    command_done_supported: supported,
                    failure_line: eval.failure_line,
                });
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            let slice = remaining.min(Duration::from_millis(WAIT_NOTIFY_SLICE_MS));
            let _ = tokio::time::timeout(slice, notified).await;
        }
    }

    /// agent 最近一次输入之后已跑完的命令（会话不存在或命令还在跑时为 None）。
    /// read / wait / kill 的 `outcome` 用它区分「命令跑完了」与「还在跑」，并带出码是否被折叠。
    pub async fn finished_command(&self, shell_id: &str) -> Option<FinishedCommand> {
        let shared = self.current_shared(shell_id).await.ok()?;
        let state = shared.state.lock().await;
        state.finished_command()
    }

    async fn current_shared(&self, shell_id: &str) -> Result<Arc<SessionShared>, SecurityError> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        Ok(Arc::clone(&entry.shared))
    }
}

/// `thread_id` 只在列表里带出：创建时 Agent 会话还没 `bind_agent_thread`。
pub(super) async fn snapshot_info(
    shell_id: &str,
    shared: &SessionShared,
    thread_id: Option<&str>,
) -> TerminalSessionInfo {
    let state = shared.state.lock().await;
    TerminalSessionInfo {
        shell_id: shell_id.to_string(),
        owner: shared.owner,
        thread_id: thread_id.map(str::to_string),
        kind: shared.kind,
        shell: shared.shell,
        status: state.status,
        command: shared.command.clone(),
        cwd: shared.cwd.clone(),
        created_at_ms: shared.created_at_ms,
        exit_code: state.exit_code,
        process_id: shared.process_id,
        log_path: shared.log_path.to_string_lossy().to_string(),
    }
}
