//! 纯终端宿主的统一同步激活与停用（方案 C 第 2 步第 3 轮）。
//!
//! 图形版由前端 `useEnterpriseSkillSync` 决定：登录且 sidecar 就绪、有企业会话时调 `sync_activate`，
//! 账号或企业切换（作用域版本变化）时重新激活，没有企业会话时调 `sync_deactivate`。纯终端宿主没有前端，
//! 这里每 [`POLL`] 在宿主里看同样的条件，变了才动：激活走与图形版命令同一个
//! [`crate::team_sync::activate`]，停用走同一个 `sync_deactivate`（[`crate::team_sync::deactivate`]）。
//!
//! 只读内存（sidecar 生命周期、凭据 broker 快照、作用域版本），没有网络请求。启动时同步本来就没激活，
//! 第一次看到「不该激活」不必停用。

use std::time::Duration;

use tokio::time::MissedTickBehavior;

use crate::state::{AppState, SidecarLifecycle};

/// 多久看一次条件（同终端回环桥看登录态的间隔）。
pub(super) const POLL: Duration = Duration::from_secs(2);

/// 该激活时的作用域指纹（企业 uuid + 作用域版本）；不该激活为 `None`。
pub(super) type Wanted = Option<(String, u64)>;

/// 要不要动：指纹变了才动（`None` → `None` 不动，含启动时）。
pub(super) fn changed(current: &Wanted, next: &Wanted) -> bool {
    current != next
}

/// 当前条件：sidecar 就绪、凭据 broker 里有带企业的会话时返回指纹。
async fn wanted(state: &AppState) -> Wanted {
    if !matches!(
        *state.sidecar_lifecycle.read().await,
        SidecarLifecycle::Ready { .. }
    ) {
        return None;
    }
    let snapshot = state.credential_broker.snapshot().await?;
    if snapshot.company_uuid.is_empty() {
        return None;
    }
    let revision = state
        .account_scope_revision
        .load(std::sync::atomic::Ordering::Acquire);
    Some((snapshot.company_uuid, revision))
}

/// `AppState` 就绪后调一次。
pub(super) fn spawn() {
    crate::runtime::spawn_background(async move {
        let mut tick = tokio::time::interval(POLL);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut current: Wanted = None;
        loop {
            tick.tick().await;
            let Some(state) = crate::host::try_app_state() else {
                continue;
            };
            let next = wanted(state).await;
            if !changed(&current, &next) {
                continue;
            }
            if next.is_some() {
                crate::team_sync::activate(state).await;
            } else if let Err(error) = crate::team_sync::deactivate().await {
                tracing::warn!(target: super::super::constants::HOST_LOG_TARGET, code = %error.code, "sync deactivate failed");
            }
            current = next;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acts_only_when_the_wanted_scope_changes() {
        let scope = Some(("company".to_owned(), 1));
        assert!(!changed(&None, &None), "启动时没激活，不必停用");
        assert!(changed(&None, &scope));
        assert!(!changed(&scope, &scope.clone()));
        assert!(
            changed(&scope, &Some(("company".to_owned(), 2))),
            "作用域换了重新激活"
        );
        assert!(changed(&scope, &None));
    }
}
