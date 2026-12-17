//! 服务端已判死、但本地尚未撤销的会话标记（他处改密，内测问题 0077）。
//!
//! 同步长连接收到 `bye{revoke_reason:"password_changed"}` 时，服务端已经撤销了本机
//! 的 access / refresh token。此时不做 refresh（必然 4221），只把当前登录上下文标记
//! 为失效：后续租约一律返回带 `error=PASSWORD_CHANGED` 的 `SessionInvalid`，由前端
//! 走与 4219/4220 相同的单飞退出流程。
//!
//! 标记绑定 `auth_context_id`，只有重新登录（`install_session`）或切账号
//! （`revoke` / `rebind_account_scope` 不匹配）才清除。

use super::*;

impl CredentialBroker {
    /// 把当前登录上下文标记为失效。
    ///
    /// 返回被标记的 `auth_context_id`；未登录或同一上下文已标记过时返回 `None`，
    /// 调用方据此保证「同一次失效只通知一次」。
    #[cfg_attr(feature = "me", allow(dead_code))] // 统一同步推送专用，Me 不编 `sync/`
    pub async fn invalidate_session(&self) -> Option<String> {
        let ctx = self.session.read().await.as_ref()?.auth_context_id.clone();
        let mut mark = self.invalidated_mark();
        if mark.as_deref() == Some(ctx.as_str()) {
            return None;
        }
        tracing::info!("credential session invalidated ctx={}", short(&ctx));
        *mark = Some(ctx.clone());
        Some(ctx)
    }

    /// 给定上下文已被标记失效时返回 `SessionInvalid`。
    pub(super) fn ensure_not_invalidated(&self, auth_context_id: &str) -> Result<(), LeaseError> {
        if self.invalidated_mark().as_deref() == Some(auth_context_id) {
            return Err(LeaseError::SessionInvalid(
                super::super::password_changed::invalidated_detail(),
            ));
        }
        Ok(())
    }

    /// 清除失效标记（重新登录 / 撤销 / 切账号）。
    pub(super) fn clear_invalidation(&self) {
        *self.invalidated_mark() = None;
    }

    fn invalidated_mark(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        // 临界区内只有赋值与比较，不会 panic；即便中毒也沿用里面的值。
        self.invalidated
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}
