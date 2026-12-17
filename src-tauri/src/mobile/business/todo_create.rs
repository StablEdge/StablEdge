//! 手机新建待办（配对方案 §6.25，方案原稿在手机仓库 `docs/desktop/手机待办-待办页与新增.md`）：
//! `todo.form` 取表单选项、`todo.create` 新建。两种模式都在登记点由宿主截下（同 `inbox.rs`）。
//!
//! - 新建走电脑「新建任务」同一条路（`issue_store::host::create`），来源记 `manual`，不合并、无链接、
//!   不外发平台；派给同事同图形版 `createDispatch.ts` 分两步：先按自己建，再经 `issue_reassign` 派出，
//!   派出失败任务保留、回执仍 `ok`，带 `colleague_dispatch: "failed"`；
//! - 档位只能选不高于本人派发默认档的（和 `todo.accept` 一样，手机永远不放开更高的执行档）；
//! - 每台设备 60 秒内最多新建 10 条，超了回 `rate_limited`，不入库；`todo.form` 只读不限流；
//! - 成功后叫醒 `inbox.changed`。
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use chrono::{Local, SecondsFormat, TimeZone};
use serde_json::{json, Value};

use super::super::events::MobileInboundPayload;
use super::super::protocol::types;
use super::super::team_todo_colleagues::colleague_list;
use super::headless::ack::{self, code, Ack, Fail};
use super::todo_create_args::{self as args, ColleaguePick};
use crate::commands::error::SerializableError;
use crate::commands::issue_colleague::reassign;
use crate::commands::issue_store::host as issue_host;
use crate::issues::codes::{ISSUE_INVALID_INPUT, ISSUE_REVIEWER_IS_ASSIGNEE, ISSUE_STORE_FAILED};
use crate::issues::colleague::model::IssueReassignInput;
use crate::issues::constants::{
    ACCEPTANCE_MAX_CHARS, DESCRIPTION_MAX_CHARS, PRIORITY_MAX, TITLE_MAX_CHARS,
};
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueType, ReviewerKind};
use crate::issues::tier::{Tier, SELF_DISPATCH_DEFAULT_TIER};
use crate::state::{AccountScopeToken, AppState};

const KINDS: &[&str] = &[types::TODO_FORM, types::TODO_CREATE];
/// 限流窗口与条数（§6.25 §6.4）。
pub(super) const RATE_WINDOW: Duration = Duration::from_secs(60);
pub(super) const RATE_MAX: usize = 10;

/// 本功能新增的回执码（并入配对方案 §6.4）。
pub(super) const RATE_LIMITED: &str = "rate_limited";

mod msg {
    pub const NOT_READY: &str = "desktop is not ready";
    pub const NO_SCOPE: &str = "desktop account is not ready";
    pub const RATE: &str = "too many new to-dos, try again later";
    pub const REFUSED: &str = "desktop refused this to-do";
    pub const FAILED: &str = "desktop could not save this to-do";
    pub const DISPATCH: &str = "to-do was created but could not be sent to the colleague";
}

pub(super) fn handles(kind: &str) -> bool {
    KINDS.contains(&kind)
}

pub(super) fn deliver(payload: MobileInboundPayload) {
    crate::runtime::spawn_background(async move {
        let MobileInboundPayload {
            device_id,
            frame_id,
            kind,
            body,
        } = payload;
        let ack = handle(&device_id, &kind, &body).await;
        ack::reply(&device_id, &frame_id, &kind, ack);
    });
}

async fn handle(device_id: &str, kind: &str, body: &Value) -> Ack {
    let state = crate::host::try_app_state()
        .ok_or_else(|| Fail::new(code::DESKTOP_UNAVAILABLE, msg::NOT_READY))?;
    if kind == types::TODO_FORM {
        return Ok(form(state, body).await);
    }
    create(state, device_id, body).await
}

/// 手机可选的档位：本人能派的里面不高于默认档的。
pub(super) fn phone_tiers(dispatch_tiers: &[Tier]) -> Vec<Tier> {
    dispatch_tiers
        .iter()
        .copied()
        .filter(|tier| *tier <= SELF_DISPATCH_DEFAULT_TIER)
        .collect()
}

fn allowed_tiers() -> Vec<Tier> {
    let info = crate::issues::service::policy_info(&Policy::current());
    phone_tiers(&info.dispatch_tiers)
}

// ── todo.form ──

async fn form(state: &'static AppState, body: &Value) -> Value {
    let keyword = ack::str_of(body, "colleague_keyword");
    let (colleagues, colleague_reason) = colleague_list(state, keyword).await;
    let tiers: Vec<Value> = allowed_tiers()
        .into_iter()
        .map(|tier| json!({ "tier": tier.as_str() }))
        .collect();
    let types: Vec<&str> = IssueType::ALL.iter().map(|kind| kind.as_str()).collect();
    let mut out = json!({
        "priorities": (0..=PRIORITY_MAX).collect::<Vec<_>>(),
        "types": types,
        "tiers": tiers,
        "default_tier": SELF_DISPATCH_DEFAULT_TIER.as_str(),
        "default_reviewer": ReviewerKind::Human.as_str(),
        "colleague_available": colleague_reason.is_none(),
        "colleagues": colleagues,
        "projects": projects(state).await,
        "agent_threads_hint": "use conversation list",
        "limits": {
            "title": TITLE_MAX_CHARS,
            "description": DESCRIPTION_MAX_CHARS,
            "acceptance": ACCEPTANCE_MAX_CHARS,
        },
    });
    if let Some(reason) = colleague_reason {
        out["colleague_reason"] = json!(reason);
    }
    out
}

/// 新开 Agent 对话可绑定的项目（未归档的）；读不到给空表。
async fn projects(state: &'static AppState) -> Vec<Value> {
    let root = state.user_root();
    let rows = crate::runtime::spawn_blocking(move || {
        crate::storage::workspace_ops::list_workspaces(&root)
    })
    .await;
    match rows {
        Ok(Ok(rows)) => rows
            .into_iter()
            .filter(|row| row.archived_at.is_none())
            .map(|row| json!({ "uuid": row.uuid, "name": row.name }))
            .collect(),
        _ => {
            tracing::warn!("mobile todo form: project list failed");
            Vec::new()
        }
    }
}

// ── todo.create ──

/// 每台设备的滑动窗口计数。纯数据，时间由调用方给。
#[derive(Debug, Default)]
pub(super) struct RateLimit {
    by_device: HashMap<String, VecDeque<Instant>>,
}

impl RateLimit {
    /// 窗口内没满就记一次并放行。
    pub(super) fn admit(&mut self, device: &str, now: Instant) -> bool {
        let hits = self.by_device.entry(device.to_owned()).or_default();
        while hits
            .front()
            .is_some_and(|at| now.duration_since(*at) >= RATE_WINDOW)
        {
            hits.pop_front();
        }
        if hits.len() >= RATE_MAX {
            return false;
        }
        hits.push_back(now);
        true
    }
}

static RATE: LazyLock<Mutex<RateLimit>> = LazyLock::new(|| Mutex::new(RateLimit::default()));

fn admit(device: &str) -> bool {
    RATE.lock()
        .unwrap_or_else(|error| error.into_inner())
        .admit(device, Instant::now())
}

/// 宿主新建的错误换成回执码：入参不对 `bad_request`，写库失败 `internal`，其余 `rejected`。
pub(super) fn create_refusal(error: &SerializableError) -> Fail {
    tracing::info!(code = %error.code, "mobile todo create refused");
    match error.code.as_str() {
        ISSUE_INVALID_INPUT | ISSUE_REVIEWER_IS_ASSIGNEE => {
            Fail::new(code::BAD_REQUEST, error.message.clone())
        }
        ISSUE_STORE_FAILED => Fail::new(code::INTERNAL, msg::FAILED),
        _ => Fail::new(code::REJECTED, msg::REFUSED),
    }
}

async fn create(state: &'static AppState, device_id: &str, body: &Value) -> Ack {
    let parsed = args::parse(body, &allowed_tiers(), SELF_DISPATCH_DEFAULT_TIER)?;
    if !admit(device_id) {
        return Err(Fail::new(RATE_LIMITED, msg::RATE));
    }
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| Fail::new(code::REJECTED, msg::NO_SCOPE))?;
    let opened_thread = parsed.input.assignee_kind == AssigneeKind::Agent
        && parsed.input.assignee_thread_id.is_none();
    let due_at = parsed.input.due_at;
    let record = issue_host::create(state, parsed.input, &token)
        .await
        .map_err(|error| create_refusal(&error))?;
    let mut out = json!({ "issue_id": record.id, "title": record.title });
    if opened_thread {
        if let Some(thread) = &record.assignee_thread_id {
            out["thread_id"] = json!(thread);
        }
    }
    if let Some(colleague) = parsed.colleague {
        let sent = dispatch(state, &record.id, colleague, due_at, token).await;
        out["colleague_dispatch"] = json!(if sent { "sent" } else { "failed" });
        if !sent {
            out["message"] = json!(msg::DISPATCH);
        }
    }
    crate::mobile::inbox_watch::kick();
    Ok(out)
}

/// 截止（毫秒）→ 发给 UB 的带本机偏移 ISO（同图形版 `toDueWire`）。
fn due_wire(due_at: Option<i64>) -> Option<String> {
    let at = Local.timestamp_millis_opt(due_at?).single()?;
    Some(at.to_rfc3339_opts(SecondsFormat::Secs, false))
}

/// 派给同事（第二步）；失败只记码，任务保留在本人名下，可在电脑上重派。
async fn dispatch(
    state: &'static AppState,
    issue_id: &str,
    colleague: ColleaguePick,
    due_at: Option<i64>,
    token: AccountScopeToken,
) -> bool {
    let input = IssueReassignInput {
        kind: Some(AssigneeKind::Colleague),
        colleague_user_uuid: Some(colleague.user_uuid),
        colleague_display: Some(colleague.display),
        due_wire: due_wire(due_at),
        note: None,
        ..IssueReassignInput::default()
    };
    match reassign(state, issue_id.to_owned(), input, token).await {
        Ok(_) => true,
        Err(error) => {
            tracing::info!(code = %error.code, "mobile todo colleague dispatch failed");
            false
        }
    }
}

#[cfg(test)]
#[path = "todo_create_tests.rs"]
mod tests;
