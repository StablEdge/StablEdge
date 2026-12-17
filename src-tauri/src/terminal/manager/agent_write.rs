//! 专注模式下 agent 对用户终端的临时写入授权（见 [`super::super::agent_grants`]）。

use super::*;

impl TerminalSessionManager {
    /// 把用户开的、仍在运行的终端交给 `thread_id` 的 agent 写入。agent 自己开的终端本来就能写，
    /// 不用登记。
    pub async fn grant_agent_write(
        &self,
        shell_id: &str,
        thread_id: &str,
    ) -> Result<(), SecurityError> {
        if thread_id.trim().is_empty() {
            return Err(SecurityError::Validation(
                "terminal grant requires a thread id".into(),
            ));
        }
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        if entry.shared.state.lock().await.status.is_terminal() {
            return Err(SecurityError::Validation(format!(
                "terminal session already finished: {shell_id}"
            )));
        }
        if entry.shared.owner == TerminalOwner::User {
            self.agent_grants.grant(shell_id, thread_id);
        }
        Ok(())
    }

    pub fn revoke_agent_write_for_thread(&self, thread_id: &str) -> Vec<String> {
        self.agent_grants.revoke_thread(thread_id)
    }

    pub fn revoke_agent_write(&self, shell_id: &str) -> bool {
        self.agent_grants.revoke_shell(shell_id)
    }

    /// agent 经网关写终端：自己开的照常写；用户开的只有登记在 `thread_id` 名下才写得进。
    pub async fn write_for_agent(
        &self,
        shell_id: &str,
        input: &str,
        thread_id: Option<&str>,
    ) -> Result<(), SecurityError> {
        if !self.agent_grants.allows(shell_id, thread_id) {
            return self.write(shell_id, input, TerminalOwner::Agent).await;
        }
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        {
            let mut state = entry.shared.state.lock().await;
            state.touch();
            state.remember_inputs(input);
        }
        let input = match entry.shared.kind {
            TerminalKind::Local => normalize_agent_input(input, entry.shared.shell),
            TerminalKind::Ssh => input.to_string(),
        };
        entry.backend.write(input.as_bytes())
    }
}
