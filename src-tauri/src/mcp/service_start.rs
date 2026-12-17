//! 冷启动一个服务器（[`super::service_runtime`] 的 `ensure_connected` 拿不到活连接时调用），带分段计时。
//!
//! 用户反馈装完 MCP 去能力页要等一会儿工具才出来：按段记准备（策略 / 信任 / 指纹 / 插值）、起进程、
//! 握手、`tools/list`、写快照的毫秒数。[`PhaseTimer`] 只输出段名、计数和毫秒数，不带服务器名称、
//! 命令行参数、环境变量或凭据。

use super::client::connection::shutdown_shared;
use super::client::handler::McpClientHandler;
use super::client::remote_plan::LaunchTarget;
use super::client::spawn::spawn;
use super::client::{Connection, StderrRing};
use super::codes::{McpError, McpResult, LOCAL_MCP_START_FAILED};
use super::constants::{
    ENSURE_CONNECTED_SLOW_WARN, ENSURE_COUNT_OK, ENSURE_PHASE_HANDSHAKE, ENSURE_PHASE_PREPARE,
    ENSURE_PHASE_SNAPSHOT, ENSURE_PHASE_SPAWN, ENSURE_PHASE_TOOLS_LIST, SECONDS_PER_MINUTE,
    STDERR_SETTLE_TIMEOUT, STDERR_SUMMARY_MAX_CHARS, STDERR_SUMMARY_MAX_LINES,
};
use super::constants_text::STDERR_SUMMARY_HEADER;
use super::service::McpService;
use crate::security::secret_env::mask::Masker;
use crate::storage::db::phase_timing::PhaseTimer;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 记下这次启动成没成（1 / 0），失败原因不进计时日志（详情 › 日志里有已脱敏的原因）。
fn record_outcome(timer: &mut PhaseTimer, ok: bool) {
    timer.count(ENSURE_COUNT_OK, usize::from(ok));
}

/// 冷启动收尾：总耗时达到阈值打 warn，否则 debug。
pub(super) fn finish_start_timing(mut timer: PhaseTimer, ok: bool) {
    record_outcome(&mut timer, ok);
    timer.finish(ENSURE_CONNECTED_SLOW_WARN);
}

/// 启动失败：打一条 WARN（server_id、code、stderr 摘要），有摘要时附在说明后面；错误码不变。
/// stderr 入环形缓冲前已经打码（[`StderrRing::pump`]）。退出码拿不到：rmcp 的 `TokioChildProcess`
/// 在握手失败时随传输一起丢弃，不暴露子进程句柄。
fn start_failure(server_id: &str, mut error: McpError, stderr: Option<String>) -> McpError {
    let summary = stderr.as_deref().unwrap_or_default();
    tracing::warn!(
        server_id,
        code = error.code,
        stderr = summary,
        "mcp server start failed"
    );
    if !summary.is_empty() {
        error.message = format!("{}\n{STDERR_SUMMARY_HEADER}\n{summary}", error.message);
    }
    error
}

/// 握手阶段的 `LOCAL_MCP_START_FAILED`（子进程起来后退出）：等 stderr 读完（有上限）再取摘要；其余结果原样返回。
async fn with_stderr_summary<T>(
    server_id: &str,
    result: McpResult<T>,
    stderr: &StderrRing,
) -> McpResult<T> {
    match result {
        Err(error) if error.code == LOCAL_MCP_START_FAILED => {
            stderr.wait_closed(STDERR_SETTLE_TIMEOUT).await;
            let summary = stderr.summary(STDERR_SUMMARY_MAX_LINES, STDERR_SUMMARY_MAX_CHARS);
            Err(start_failure(server_id, error, summary))
        }
        other => other,
    }
}

impl McpService {
    pub(super) async fn start(
        &self,
        server_id: &str,
        timer: &mut PhaseTimer,
    ) -> McpResult<Arc<Connection>> {
        let prepared = self.prepare_launch(server_id).await?;
        timer.lap(ENSURE_PHASE_PREPARE);
        let record = prepared.record;
        let (events_log, stderr, dirty) = self.with_runtime(server_id, |rt| {
            rt.starting = true;
            rt.name = record.draft.name.clone();
            rt.idle_timeout =
                Duration::from_secs(u64::from(record.draft.idle_timeout_min) * SECONDS_PER_MINUTE);
            rt.stderr.clear();
            rt.tools_dirty.store(false, Ordering::SeqCst);
            (rt.events.clone(), rt.stderr.clone(), rt.tools_dirty.clone())
        });
        self.emit_status(server_id);
        let startup = Duration::from_secs(u64::from(record.draft.startup_timeout_sec));
        let mut target = prepared.target;
        let opened = match &mut target {
            LaunchTarget::Stdio(plan) => {
                let masker = Arc::new(Masker::new(&plan.secrets));
                let handler = McpClientHandler::new(events_log.clone(), masker.clone(), dirty);
                let spawned =
                    spawn(plan, &masker).map_err(|e| start_failure(server_id, e, None))?;
                timer.lap(ENSURE_PHASE_SPAWN);
                let opened = Connection::open(spawned, handler, stderr.clone(), startup).await;
                with_stderr_summary(server_id, opened, &stderr).await
            }
            LaunchTarget::Remote(plan) => {
                for warning in &plan.warnings {
                    events_log.catalog(warning);
                }
                // 声明了 OAuth 的服务器在这里注入令牌（打码器随之包含令牌）；握手 401 时刷新一次再连。
                self.open_remote_authed(&record, plan, &events_log, &dirty, startup)
                    .await
            }
        };
        // 握手超时也记一段，慢在哪一步一眼可见。
        timer.lap(ENSURE_PHASE_HANDSHAKE);
        let conn = Arc::new(opened?);
        events_log.started(&format!(
            "connected (protocol {})",
            conn.info.protocol_version.as_deref().unwrap_or("unknown")
        ));
        let listed = conn.list_tools().await;
        timer.lap(ENSURE_PHASE_TOOLS_LIST);
        let synced = match listed {
            Ok(listing) => {
                let auto_accept = prepared.policy.new_tools_auto_enabled;
                let stored = self
                    .store_listing(server_id, &conn, listing, auto_accept)
                    .await;
                timer.lap(ENSURE_PHASE_SNAPSHOT);
                stored
            }
            Err(error) => Err(error),
        };
        if let Err(error) = synced {
            shutdown_shared(conn).await;
            return Err(error);
        }
        self.with_runtime(server_id, |rt| {
            rt.conn = Some(conn.clone());
            rt.last_used = Instant::now();
        });
        Ok(conn)
    }
}

#[cfg(test)]
mod tests {
    use super::super::constants::{ENSURE_PHASE_LOCK, ENSURE_PHASE_ROOM, ENSURE_TIMING_KEY};
    use super::*;
    use std::collections::HashSet;

    /// 冷启动日志里按顺序出现的段（远程没有 `spawn`）。
    const PHASES: [&str; 7] = [
        ENSURE_PHASE_LOCK,
        ENSURE_PHASE_ROOM,
        ENSURE_PHASE_PREPARE,
        ENSURE_PHASE_SPAWN,
        ENSURE_PHASE_HANDSHAKE,
        ENSURE_PHASE_TOOLS_LIST,
        ENSURE_PHASE_SNAPSHOT,
    ];

    #[test]
    fn timing_names_are_distinct_plain_tokens() {
        assert_eq!(ENSURE_TIMING_KEY, "mcp.ensure_connected");
        let names: Vec<&str> = PHASES.iter().copied().chain([ENSURE_COUNT_OK]).collect();
        let unique: HashSet<&str> = names.iter().copied().collect();
        assert_eq!(unique.len(), names.len());
        for name in names {
            let plain = name.chars().all(|c| c.is_ascii_lowercase() || c == '_');
            assert!(!name.is_empty() && plain, "{name}");
        }
    }

    #[test]
    fn render_puts_outcome_first_then_phases_in_order() {
        let mut timer = PhaseTimer::start(ENSURE_TIMING_KEY);
        for phase in PHASES {
            timer.lap(phase);
        }
        record_outcome(&mut timer, false);
        let rendered = timer.render();
        assert!(rendered.starts_with("ok=0 lock_wait="), "{rendered}");
        assert!(rendered.contains("ms handshake="), "{rendered}");
        assert!(
            rendered.ends_with("ms") && rendered.contains(" snapshot_sync="),
            "{rendered}"
        );
        finish_start_timing(PhaseTimer::start(ENSURE_TIMING_KEY), true);
    }

    #[test]
    fn start_failure_appends_stderr_and_keeps_the_code() {
        let base = || McpError::new(LOCAL_MCP_START_FAILED, "connection closed");
        let plain = start_failure("s1", base(), None);
        assert_eq!(plain, base());
        let with = start_failure("s1", base(), Some("error: no such package".into()));
        assert_eq!(with.code, LOCAL_MCP_START_FAILED);
        assert_eq!(
            with.message,
            format!("connection closed\n{STDERR_SUMMARY_HEADER}\nerror: no such package")
        );
    }

    #[tokio::test]
    async fn only_start_failed_gets_the_stderr_summary() {
        use super::super::codes::LOCAL_MCP_START_TIMEOUT;
        let ring = StderrRing::new();
        let data: &[u8] = b"first\nTOKEN=[redacted]\nlast words\n";
        ring.clone().pump(data, Arc::new(Masker::default())).await;
        let failed: McpResult<()> = Err(McpError::new(LOCAL_MCP_START_FAILED, "closed"));
        let error = with_stderr_summary("s1", failed, &ring).await.unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_START_FAILED);
        let tail = "\nfirst\nTOKEN=[redacted]\nlast words";
        assert!(error.message.ends_with(tail), "{}", error.message);
        let timeout = McpError::new(LOCAL_MCP_START_TIMEOUT, "slow");
        let kept = with_stderr_summary("s1", Err::<(), _>(timeout.clone()), &ring).await;
        assert_eq!(kept.unwrap_err(), timeout);
    }
}
