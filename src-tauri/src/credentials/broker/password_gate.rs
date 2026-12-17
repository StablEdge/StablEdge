//! UB 首次登录强制改密（Q-91）的 broker 侧门禁与标志翻转。
//!
//! 标志为真时只签 `UserFirst` 租约（改密、`me`、`refresh` 都走它），`Effective` 租约
//! 一律返回 [`LeaseError::PasswordChangeRequired`]：访问 DAB / 业务接口必然被 403 拦下，
//! 提前拒绝可以免掉一次往返，也让调用方拿到稳定的错误码而不是落进「凭据被拒」。
//!
//! 置真的信号：登录安装、`op=refresh` 响应、请求被 UB / DAB 以 403 + 4223 拒绝；
//! 清回 false **只**认 `op=refresh` 响应里的 `false`。每次翻转广播一次宿主事件。

use super::*;
use crate::credentials::password_change_event::{self, SOURCE_REFRESH, SOURCE_REJECTED};
use crate::credentials::password_change_required::HOST_ERROR_MESSAGE;

impl BrokerSession {
    /// 把一次 refresh 的结果写进会话。返回「需要改密」标志是否因此翻转。
    pub(super) fn apply_refresh(&mut self, refreshed: RefreshResult) -> bool {
        self.user_access = refreshed.access_token;
        self.user_expires_at = jwt::expires_at(&self.user_access);
        self.refresh_token = refreshed.refresh_token;
        match refreshed.must_change_password {
            Some(flag) if flag != self.must_change_password => {
                self.must_change_password = flag;
                true
            }
            _ => false,
        }
    }
}

/// 标志为真时拒绝 `Effective` 租约；`UserFirst` 照常签发。
pub(super) fn check_password_gate(
    session: &BrokerSession,
    scope: TokenScope,
) -> Result<(), LeaseError> {
    if session.must_change_password && scope == TokenScope::Effective {
        return Err(LeaseError::PasswordChangeRequired(
            HOST_ERROR_MESSAGE.to_string(),
        ));
    }
    Ok(())
}

impl CredentialBroker {
    /// 当前会话是否处于强制改密状态。后台同步 / 任务轮询据此跳过 tick。
    pub async fn password_change_required(&self) -> bool {
        self.session
            .read()
            .await
            .as_ref()
            .is_some_and(|session| session.must_change_password)
    }

    /// 某个请求被 UB / DAB 以 403 + 4223 拒绝后调用：把标志置真并落盘。
    ///
    /// 返回是否翻转（未登录或本就为真时为 `false`）；翻转时广播 `auth_password_change_required`。
    pub async fn mark_password_change_required(&self) -> bool {
        {
            let mut guard = self.session.write().await;
            let Some(session) = guard.as_mut() else {
                return false;
            };
            if session.must_change_password {
                return false;
            }
            session.must_change_password = true;
            // 落盘失败不回滚：宁可本次进程内挡在改密页，也不能放行注定被拒的请求。
            if let Err(error) = self.sink.persist(&session.persisted()) {
                tracing::warn!("credential session persist failed on password gate: {error}");
            }
            tracing::info!(
                "password change required ctx={}",
                short(&session.auth_context_id)
            );
        }
        password_change_event::emit(true, SOURCE_REJECTED);
        true
    }

    /// 强制做一次 `op=refresh`，以响应里的 `must_change_password` 重新判定标志
    /// （前端改密成功后的「重新检查」走这里）。返回刷新后的快照。
    pub async fn refresh_session(&self) -> Result<CredentialSnapshot, LeaseError> {
        let _renew = self.renew_lock.lock().await;
        let stale = {
            let guard = self.session.read().await;
            guard.as_ref().ok_or(LeaseError::NotAuthenticated)?.clone()
        };
        self.ensure_not_invalidated(&stale.auth_context_id)?;
        if stale.refresh_token.is_empty() {
            return Err(LeaseError::SessionInvalid(
                "no refresh token available".to_string(),
            ));
        }
        let refreshed = self
            .rotator
            .refresh(&stale.refresh_token, &stale.op_context())
            .await
            .map_err(renewal::classify_op_error)?;
        let mut working = stale.clone();
        let flipped = working.apply_refresh(refreshed);
        self.commit(&stale, &mut working, ObserveOnly::RefreshOnly)
            .await?;
        announce_refresh_flip(flipped, working.must_change_password);
        self.snapshot().await.ok_or(LeaseError::NotAuthenticated)
    }
}

/// refresh 让标志翻转时广播（已提交之后调用，避免广播了却没落地）。
pub(super) fn announce_refresh_flip(flipped: bool, required: bool) {
    if flipped {
        tracing::info!(required, "password change flag updated by refresh");
        password_change_event::emit(required, SOURCE_REFRESH);
    }
}
