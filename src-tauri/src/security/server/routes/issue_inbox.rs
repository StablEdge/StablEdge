//! `/secure/issue/inbox` — Agent 待办工具的只读部分（同事三线接口 v1 §2.2），只给 sidecar 用：
//! `list_inbox`（等我接）、`list_doing`（我在做的）、`list_review`（等我验收），以及出确认卡前的
//! 校验 `inbox_item` / `review_item`。
//!
//! 这里没有任何写动作：接受、拒绝、批准、打回都由 sidecar 出确认卡（`task_action_confirm`），本人点了
//! 之后前端调待办页同一套命令。外部任务的会话一律拒绝（`ISSUE_AGENT_INBOX_DENIED`），免得外部正文借
//! Agent 读到本人别的任务。
//!
//! 同事派来、还没接受的任务在 UB 收件箱里，先在异步段读好（翻页有上限），读不到就只列本机条目并在
//! `degraded` 里说明；其余都在阻塞段读本机任务库。

use super::super::{auth, SecurityState};
use super::issue_inbox_offers::{fetch_offers, Offers};
use crate::issues::agent_inbox::{self, AgentPendingItem, ItemIntent};
use crate::issues::agent_inbox_brief::{self as brief, IssueBrief};
use crate::issues::agent_inbox_card::{self as card, CardPreview};
use crate::issues::codes::{IssueError, ISSUE_AGENT_INBOX_DENIED};
use crate::issues::constants::AGENT_INBOX_DENIED_MESSAGE;
use crate::issues::exec_cap::external_session;
use crate::issues::gate::{owner_chain, HostParents};
use crate::issues::intake::service as intake_service;
use crate::issues::untrusted::UNTRUSTED_NOTE;
use crate::issues::{rows, service, store};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum InboxAction {
    ListInbox {
        #[serde(default)]
        limit: Option<u32>,
    },
    ListDoing {
        #[serde(default)]
        limit: Option<u32>,
    },
    ListReview {
        #[serde(default)]
        limit: Option<u32>,
    },
    InboxItem {
        item_key: String,
        #[serde(default)]
        intent: Option<ItemIntent>,
    },
    ReviewItem {
        issue_id: String,
    },
}

impl InboxAction {
    fn needs_offers(&self) -> bool {
        matches!(
            self,
            InboxAction::ListInbox { .. } | InboxAction::InboxItem { .. }
        )
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct InboxRequest {
    thread_id: String,
    #[serde(flatten)]
    action: InboxAction,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct InboxResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Vec<AgentPendingItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    item: Option<AgentPendingItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Vec<IssueBrief>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<IssueBrief>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<usize>,
    /// 截断时没列出的条数与给模型的提示。
    #[serde(skip_serializing_if = "Option::is_none")]
    more: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    /// 标题、来源名里有别人写的原文时附上的说明（见 [`UNTRUSTED_NOTE`]）。
    untrusted_note: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    degraded: Option<&'static str>,
    /// 出卡前校验才给：卡片题面用的原文预览，sidecar 不回给模型（见 `issues::agent_inbox_card`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    card: Option<CardPreview>,
}

/// 任务域错误 → 路由错误（`<code>: <message>`，带 key 时附在后面）；计数与查人路由共用。
pub(crate) fn security_error(error: IssueError) -> SecurityError {
    let message = format!("{}: {}", error.code, error.message);
    match error.key {
        Some(key) => SecurityError::Validation(format!("{message} (key={key})")),
        None => SecurityError::Validation(message),
    }
}

pub(crate) fn handle(
    conn: &rusqlite::Connection,
    user_db: Option<&rusqlite::Connection>,
    threads: &[String],
    action: InboxAction,
    offers: &Offers,
) -> Result<InboxResponse, IssueError> {
    let now = store::now_ms();
    let issues = rows::list(conn, true, now)?;
    let base = InboxResponse {
        untrusted_note: UNTRUSTED_NOTE,
        degraded: offers.degraded,
        ..Default::default()
    };
    let all_items = || -> Result<Vec<AgentPendingItem>, IssueError> {
        let intake = intake_service::listing(conn, false)?.items;
        Ok(agent_inbox::all_items(
            conn,
            &offers.found,
            &intake,
            &issues,
            now,
        ))
    };
    Ok(match action {
        InboxAction::ListInbox { limit } => {
            let found = agent_inbox::list_inbox(all_items()?, limit);
            InboxResponse {
                items: Some(found.items),
                total: Some(found.total),
                more: Some(found.more),
                note: found.note,
                ..base
            }
        }
        InboxAction::InboxItem { item_key, intent } => {
            let all = all_items()?;
            let card = all
                .iter()
                .find(|entry| entry.item.key == item_key.trim())
                .map(|entry| card::of_pending(&entry.item));
            InboxResponse {
                item: Some(agent_inbox::inbox_item(all, &item_key, intent)?),
                card,
                ..base
            }
        }
        InboxAction::ListDoing { limit } => {
            let all = brief::doing(conn, &issues, threads, &user_db);
            briefs(base, agent_inbox::limited(all, limit))
        }
        InboxAction::ListReview { limit } => {
            let all = brief::review(conn, &issues, threads, &user_db);
            briefs(base, agent_inbox::limited(all, limit))
        }
        InboxAction::ReviewItem { issue_id } => {
            let found = brief::review_item(conn, &issues, &issue_id, threads, &user_db)?;
            let card = issues
                .iter()
                .find(|issue| issue.id == found.issue_id)
                .map(|issue| card::of_review(issue, &user_db));
            InboxResponse {
                issue: Some(found),
                card,
                ..base
            }
        }
    })
}

fn briefs(base: InboxResponse, found: agent_inbox::Limited<IssueBrief>) -> InboxResponse {
    InboxResponse {
        issues: Some(found.items),
        total: Some(found.total),
        more: Some(found.more),
        note: found.note,
        // 这两个列表只读本机任务库，不受收件箱读取影响。
        degraded: None,
        ..base
    }
}

/// `POST /secure/issue/inbox`
pub(crate) async fn inbox(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<InboxRequest>,
) -> Result<Json<InboxResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue inbox requires sidecar token".into(),
        ));
    }
    let thread = request.thread_id.trim().to_owned();
    if thread.is_empty() {
        return Err(SecurityError::Validation(
            "issue inbox requires thread_id".into(),
        ));
    }
    let user_root = state.user_root();
    if external_session(user_root.clone(), Some(&thread)).await {
        return Err(security_error(IssueError::new(
            ISSUE_AGENT_INBOX_DENIED,
            AGENT_INBOX_DENIED_MESSAGE,
        )));
    }
    let offers = if request.action.needs_offers() {
        fetch_offers().await
    } else {
        Offers::default()
    };
    let response = tokio::task::spawn_blocking(move || {
        crate::storage::db::user_db_pool::with_optional_user_db(&user_root, |user_db| {
            let threads = owner_chain(&thread, &HostParents { user_db });
            let conn = service::open(&user_root).map_err(SecurityError::Validation)?;
            handle(&conn, user_db, &threads, request.action, &offers).map_err(security_error)
        })
    })
    .await
    .map_err(|error| SecurityError::SandboxExecution(format!("issue inbox task: {error}")))??;
    Ok(Json(response))
}

#[cfg(test)]
#[path = "issue_inbox_tests.rs"]
mod tests;
