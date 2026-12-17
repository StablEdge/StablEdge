//! `todo.create` 的入参核对（§6.25 §2）：纯函数，不碰宿主。超长、类型不对一律 `bad_request`，
//! 不静默截断；档位不在 `todo.form.tiers` 里回 `rejected`。
use serde_json::Value;

use super::headless::ack::{code, Fail};
use crate::issues::constants::{
    ACCEPTANCE_MAX_CHARS, DESCRIPTION_MAX_CHARS, PRIORITY_MAX, TITLE_MAX_CHARS,
};
use crate::issues::model::{AssigneeKind, IssueCreateInput, IssueType, ReviewerKind};
use crate::issues::tier::Tier;

/// `due_at` 只认 2000-01-01 到 2100-01-01 之间的毫秒（不拒绝过去的时间，电脑也不拒）。
const DUE_MIN_MS: i64 = 946_684_800_000;
const DUE_MAX_MS: i64 = 4_102_444_800_000;

/// 派给同事：先按自己建，再派出（同图形版 `createDispatch.ts`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ColleaguePick {
    pub user_uuid: String,
    pub display: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct CreateArgs {
    pub input: IssueCreateInput,
    pub colleague: Option<ColleaguePick>,
}

fn bad(message: impl Into<String>) -> Fail {
    Fail::new(code::BAD_REQUEST, message)
}

/// 可省的字符串：缺省或 `null` 为 `None`，不是字符串回 `bad_request`。
fn opt_str(body: &Value, key: &str) -> Result<Option<String>, Fail> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(bad(format!("{key} must be a string"))),
    }
}

/// 可省、去掉首尾空白后可为空的 id：空串按没给。
fn opt_id(body: &Value, key: &str) -> Result<Option<String>, Fail> {
    Ok(opt_str(body, key)?
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty()))
}

fn text_within(body: &Value, key: &str, max: usize) -> Result<String, Fail> {
    let text = opt_str(body, key)?.unwrap_or_default();
    if text.chars().count() > max {
        return Err(bad(format!("{key} is longer than {max} characters")));
    }
    Ok(text)
}

fn opt_int(body: &Value, key: &str) -> Result<Option<i64>, Fail> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .map(Some)
            .ok_or_else(|| bad(format!("{key} must be an integer"))),
    }
}

fn title(body: &Value) -> Result<String, Fail> {
    let title = opt_str(body, "title")?.unwrap_or_default();
    let title = title.trim();
    if title.is_empty() {
        return Err(bad("title is required"));
    }
    if title.chars().count() > TITLE_MAX_CHARS {
        return Err(bad(format!(
            "title is longer than {TITLE_MAX_CHARS} characters"
        )));
    }
    Ok(title.to_owned())
}

fn priority(body: &Value) -> Result<i32, Fail> {
    match opt_int(body, "priority")? {
        None => Ok(0),
        Some(value) if (0..=i64::from(PRIORITY_MAX)).contains(&value) => Ok(value as i32),
        Some(_) => Err(bad(format!("priority must be 0..={PRIORITY_MAX}"))),
    }
}

fn due_at(body: &Value) -> Result<Option<i64>, Fail> {
    match opt_int(body, "due_at")? {
        None => Ok(None),
        Some(ms) if (DUE_MIN_MS..DUE_MAX_MS).contains(&ms) => Ok(Some(ms)),
        Some(_) => Err(bad("due_at is out of range")),
    }
}

fn issue_type(body: &Value) -> Result<Option<IssueType>, Fail> {
    match opt_str(body, "type")? {
        None => Ok(None),
        Some(raw) => IssueType::parse(&raw)
            .map(Some)
            .ok_or_else(|| bad("unknown type")),
    }
}

/// 档位：缺省用默认档；必须在手机可选的档位里。
fn max_tier(body: &Value, allowed: &[Tier], default: Tier) -> Result<Tier, Fail> {
    let tier = match opt_str(body, "max_tier")? {
        None => default,
        Some(raw) => Tier::parse(&raw).ok_or_else(|| bad("unknown max_tier"))?,
    };
    if !allowed.contains(&tier) {
        return Err(Fail::new(
            code::REJECTED,
            "this tier needs to be granted on the desktop",
        ));
    }
    Ok(tier)
}

type Assignee = (AssigneeKind, Option<String>, Option<String>, Option<String>);

/// 负责人：`(种类, 执行对话, 新开对话的项目, 新开对话的模型)` 与派给的同事。
fn assignee(body: &Value) -> Result<(Assignee, Option<ColleaguePick>), Fail> {
    let assignee = body
        .get("assignee")
        .filter(|value| value.is_object())
        .ok_or_else(|| bad("assignee is required"))?;
    let kind = opt_str(assignee, "kind")?
        .and_then(|raw| AssigneeKind::parse(&raw))
        .ok_or_else(|| bad("assignee.kind must be self, agent or colleague"))?;
    match kind {
        AssigneeKind::SelfUser => Ok(((AssigneeKind::SelfUser, None, None, None), None)),
        AssigneeKind::Agent => {
            let thread = opt_id(assignee, "thread_id")?;
            let workspace = opt_id(assignee, "workspace_uuid")?;
            let model = opt_id(assignee, "model_key")?;
            Ok(((AssigneeKind::Agent, thread, workspace, model), None))
        }
        AssigneeKind::Colleague => {
            let user_uuid = opt_id(assignee, "colleague_id")?
                .ok_or_else(|| bad("assignee.colleague_id is required"))?;
            let display = opt_str(assignee, "display")?.unwrap_or_default();
            let pick = ColleaguePick { user_uuid, display };
            Ok(((AssigneeKind::SelfUser, None, None, None), Some(pick)))
        }
    }
}

/// 验收人：缺省本人；Agent 验收要给对话（不能等于执行对话由宿主判）。
fn reviewer(body: &Value) -> Result<(ReviewerKind, Option<String>), Fail> {
    let Some(reviewer) = body.get("reviewer").filter(|value| !value.is_null()) else {
        return Ok((ReviewerKind::Human, None));
    };
    let kind = opt_str(reviewer, "kind")?
        .map(|raw| ReviewerKind::parse(&raw).ok_or_else(|| bad("unknown reviewer.kind")))
        .transpose()?
        .unwrap_or(ReviewerKind::Human);
    match kind {
        ReviewerKind::Human => Ok((ReviewerKind::Human, None)),
        ReviewerKind::Agent => {
            let thread = opt_id(reviewer, "thread_id")?
                .ok_or_else(|| bad("reviewer.thread_id is required"))?;
            Ok((ReviewerKind::Agent, Some(thread)))
        }
    }
}

/// 整帧核对，换成宿主的新建入参（来源记手动、不合并、无链接、不外发平台）。
pub(super) fn parse(body: &Value, allowed: &[Tier], default: Tier) -> Result<CreateArgs, Fail> {
    let ((assignee_kind, assignee_thread_id, workspace_uuid, model_key), colleague) =
        assignee(body)?;
    let (reviewer_kind, reviewer_thread_id) = reviewer(body)?;
    if reviewer_thread_id.is_some() && reviewer_thread_id == assignee_thread_id {
        return Err(bad(
            "reviewer.thread_id must differ from assignee.thread_id",
        ));
    }
    let input = IssueCreateInput {
        title: title(body)?,
        description: text_within(body, "description", DESCRIPTION_MAX_CHARS)?,
        acceptance: text_within(body, "acceptance", ACCEPTANCE_MAX_CHARS)?,
        priority: priority(body)?,
        due_at: due_at(body)?,
        assignee_kind,
        assignee_thread_id,
        workspace_uuid,
        reviewer_kind: Some(reviewer_kind),
        reviewer_thread_id,
        max_tier: Some(max_tier(body, allowed, default)?),
        merge_on_accept: false,
        links: Vec::new(),
        source: None,
        issue_type: issue_type(body)?,
        sync_routes: Vec::new(),
        model_key,
    };
    Ok(CreateArgs { input, colleague })
}
