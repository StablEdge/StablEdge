//! Agent 侧待办与外部任务路由族的挂载（从 `server/mod.rs` 的 `build_router` 拆出，守行数基线）。
//! 各路由的实现仍在各自子模块；本文件只做装配，登记见 `exec_cap_route_tables` 的 `MERGED_BASE`。
//!
//! | 方法 | 路径 | 调用方 | 安全守卫 | 实现位置 |
//! |------|------|--------|----------|----------|
//! | POST | `/secure/issue/inbox` | sidecar | token；只读待办列表，外部任务会话以 `ISSUE_AGENT_INBOX_DENIED` 拒绝 | [`super::issue_inbox`] |
//! | POST | `/secure/issue/inbox/summary` | sidecar | token；只读待办计数（head `inbox`），外部任务会话以 `ISSUE_AGENT_INBOX_DENIED` 拒绝 | [`super::issue_inbox_summary`] |
//! | POST | `/secure/issue/person/lookup` | sidecar | token；按来源查人（最多 10 条，不落库），外部任务会话以 `ISSUE_AGENT_INBOX_DENIED` 拒绝 | [`super::issue_person`] |
//! | POST | `/secure/issue/ext/decide` | sidecar | token + 宿主真值表（`ext_decide_gate`）：只收本机会话；`check` 回卡片预览，`execute` 无确认执行（安全确认关着或无人值守且权限档允许写），其余 `ISSUE_ACTION_NEEDS_CONFIRMATION` / `ISSUE_EXT_DECIDE_CARD_REQUIRED` | [`super::issue_ext_decide`] |
//! | POST | `/secure/issue/ext/context` | sidecar | token + `ext_decide_gate::refused`：`prepare` 算 client_ref / `context_thread_key` 并签票，`store` 校验、截到 1 MiB、gzip 落盘 `audit-context/`（0.4.7 P11）；失败不挡决定 | [`super::issue_ext_context`] |
//! | POST | `/secure/issue/session-origin` | sidecar | token；只读，审批卡标注是否外部任务会话发起（只展示） | [`super::issue_session_origin`] |

use axum::{routing::post, Router};

use crate::security::server::SecurityState;

use super::{issue_inbox, issue_inbox_summary, issue_session_origin};

pub(crate) fn router() -> Router<SecurityState> {
    let router = Router::new()
        .route("/secure/issue/inbox", post(issue_inbox::inbox))
        .route(
            "/secure/issue/inbox/summary",
            post(issue_inbox_summary::inbox_summary),
        )
        .route(
            "/secure/issue/session-origin",
            post(issue_session_origin::session_origin),
        );
    external_platform(router)
}

/// 查人、外部审批与上下文包建在外部任务平台上，只属于团队版（Q-604 乙）：Me 档不挂，sidecar 调到
/// 回 404。
#[cfg(not(feature = "me"))]
fn external_platform(router: Router<SecurityState>) -> Router<SecurityState> {
    use super::{issue_ext_context, issue_ext_decide, issue_person};
    router
        .route(
            "/secure/issue/person/lookup",
            post(issue_person::person_lookup),
        )
        .route(
            "/secure/issue/ext/decide",
            post(issue_ext_decide::ext_decide),
        )
        .route(
            "/secure/issue/ext/context",
            post(issue_ext_context::ext_context),
        )
}

#[cfg(feature = "me")]
fn external_platform(router: Router<SecurityState>) -> Router<SecurityState> {
    router
}
