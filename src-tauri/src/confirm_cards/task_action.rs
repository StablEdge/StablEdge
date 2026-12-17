//! 处理同事任务（`task_action_confirm`，动作 accept / decline / approve / return）：题面、留言、回执。
//!
//! 照图形版 `entities/chat/taskActionConfirmKind.ts`、`features/issues/agent-task-action/`
//! （`taskActionKey.ts`、`taskActionMessage.ts`、`taskActionErrors.ts`、`taskActionCardModel.ts`）：
//! - 题面：动作不认识回「不支持」；`item_key` 与 `issue_id` 都空回字段不合法；`to_thread` 不认识按 `this`。
//! - 留言（只有验收有）：approve 取 `comment`、return 取 `reason`；上限走同事那一路 approve 4000、
//!   return 500，走本机验收 1000；按码点截断；return 不能为空。本人改的留言放 `edits.message`。
//! - 回执：成功是动作名（accept 带 `to_thread=`），验收再按行追加留言；失败是 `CODE: 说明`。
//!
//! 真实执行在 [`super::task_action_exec`]。

use serde_json::{json, Value};

use super::{integer_of, text_of, Refusal};
use crate::issues::colleague::constants::TASK_REASON_MAX_CHARS;
use crate::issues::constants::REASON_MAX_CHARS as REVIEW_REASON_MAX_CHARS;

pub(super) const SPEC_FIELD: &str = "task_action";
pub(super) const FIELD_ACTION: &str = "action";
/// 本人在终端里改的留言（验收）或拒绝原因（外部审批）。
pub(super) const EDIT_MESSAGE: &str = "message";
/// 转发回复的上限（图形版 `SHARE_LIMITS.REPLY_MAX_CHARS`）。
const REPLY_MAX_CHARS: usize = 4_000;

/// 前端判出来的失败码（与图形版 `TASK_ACTION_CODE` 一致，登记在 docs/error-codes.md）。
pub(crate) mod codes {
    pub const NOT_PENDING: &str = "ISSUE_ITEM_NOT_PENDING";
    pub const TARGET_MISSING: &str = "ISSUE_ACTION_TARGET_MISSING";
    pub const ACCEPTED_WITHOUT_ISSUE: &str = "ISSUE_ACTION_ACCEPTED_WITHOUT_ISSUE";
    pub const FAILED: &str = "ISSUE_ACTION_EXEC_FAILED";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Action {
    Accept,
    Decline,
    Approve,
    Return,
}

impl Action {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "accept" => Some(Self::Accept),
            "decline" => Some(Self::Decline),
            "approve" => Some(Self::Approve),
            "return" => Some(Self::Return),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Accept => "accept",
            Self::Decline => "decline",
            Self::Approve => "approve",
            Self::Return => "return",
        }
    }
}

/// accept 交给谁。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToThread {
    This,
    New,
    SelfUser,
}

impl ToThread {
    fn parse(raw: &str) -> Self {
        match raw {
            "new" => Self::New,
            "self" => Self::SelfUser,
            _ => Self::This,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::This => "this",
            Self::New => "new",
            Self::SelfUser => "self",
        }
    }
}

/// approve / return 走哪一路。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReviewVia {
    Colleague,
    Thread,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActionSpec {
    pub action: Action,
    pub item_key: String,
    pub issue_id: String,
    pub reason: String,
    pub comment: String,
    pub to_thread: ToThread,
    pub thread_id: String,
    pub review_via: Option<ReviewVia>,
}

/// 确认后要执行的：题面（留言已换成本人确认的原文）+ accept 交给的对话（题面没给时取这一轮的）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActionPlan {
    pub spec: ActionSpec,
    pub thread_id: String,
}

/// 验收留言的规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MessageRule {
    pub field: &'static str,
    pub max: usize,
    pub required: bool,
    pub to_colleague: bool,
}

pub(crate) fn message_rule(spec: &ActionSpec) -> Option<MessageRule> {
    let approve = spec.action == Action::Approve;
    if !approve && spec.action != Action::Return {
        return None;
    }
    let to_colleague = spec.review_via == Some(ReviewVia::Colleague);
    let max = match (to_colleague, approve) {
        (true, true) => REPLY_MAX_CHARS,
        (true, false) => TASK_REASON_MAX_CHARS,
        (false, _) => REVIEW_REASON_MAX_CHARS,
    };
    Some(MessageRule {
        field: if approve { "comment" } else { "reason" },
        max,
        required: !approve,
        to_colleague,
    })
}

/// 按上限截断（按码点计）：`(文字, 是否截断过)`。
pub(crate) fn clip(text: &str, max: usize) -> (String, bool) {
    match text.char_indices().nth(max) {
        Some((at, _)) => (text[..at].to_owned(), true),
        None => (text.to_owned(), false),
    }
}

fn spec_object(question: &Value) -> Option<&Value> {
    question.get(SPEC_FIELD).filter(|spec| spec.is_object())
}

fn parse(question: &Value) -> Result<ActionSpec, Refusal> {
    let spec = spec_object(question).ok_or_else(|| Refusal::FieldsInvalid(SPEC_FIELD.into()))?;
    let action = Action::parse(&text_of(spec, FIELD_ACTION)).ok_or(Refusal::UnsupportedKind)?;
    let item_key = text_of(spec, "item_key");
    let issue_id = text_of(spec, "issue_id");
    if item_key.is_empty() && issue_id.is_empty() {
        return Err(Refusal::FieldsInvalid("item_key".into()));
    }
    let review_via = match text_of(spec, "review_via").as_str() {
        "colleague" => Some(ReviewVia::Colleague),
        "thread" => Some(ReviewVia::Thread),
        _ => None,
    };
    Ok(ActionSpec {
        action,
        item_key,
        issue_id,
        reason: text_of(spec, "reason"),
        comment: text_of(spec, "comment"),
        to_thread: ToThread::parse(&text_of(spec, "to_thread")),
        thread_id: text_of(spec, "thread_id"),
        review_via,
    })
}

/// `edits.message`：没给为 `None`，给了必须是字符串。
pub(super) fn edited_message(edits: &Value) -> Result<Option<String>, Refusal> {
    match edits.get(EDIT_MESSAGE) {
        None => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(Refusal::FieldsInvalid(EDIT_MESSAGE.into())),
    }
}

/// 执行计划：验收留言换成本人确认的原文（截断到上限，必填的不能为空）。
pub(crate) fn plan(
    question: &Value,
    edits: &Value,
    turn_thread: &str,
) -> Result<ActionPlan, Refusal> {
    let mut spec = parse(question)?;
    let edited = edited_message(edits)?;
    if let Some(rule) = message_rule(&spec) {
        let slot = if rule.field == "comment" {
            &mut spec.comment
        } else {
            &mut spec.reason
        };
        let (text, _) = clip(edited.as_deref().unwrap_or(slot.as_str()), rule.max);
        if rule.required && text.trim().is_empty() {
            return Err(Refusal::FieldsInvalid(EDIT_MESSAGE.into()));
        }
        *slot = text;
    }
    let thread_id = if spec.thread_id.is_empty() {
        turn_thread.to_owned()
    } else {
        spec.thread_id.clone()
    };
    Ok(ActionPlan { spec, thread_id })
}

/// `prepare` 的 `card`：规整后的题面与原文预览；验收卡带 `message`（规则与截断后的初始留言）。
pub(crate) fn view(question: &Value) -> Result<Value, Refusal> {
    let spec = parse(question)?;
    let raw = spec_object(question).cloned().unwrap_or(Value::Null);
    let preview = raw.get("preview").filter(|p| p.is_object());
    let exec = raw.get("exec_preview").filter(|p| p.is_object());
    let message = message_rule(&spec).map(|rule| {
        let original = if rule.field == "comment" {
            &spec.comment
        } else {
            &spec.reason
        };
        let (text, clipped) = clip(original, rule.max);
        json!({
            "field": rule.field,
            "max": rule.max,
            "required": rule.required,
            "to_colleague": rule.to_colleague,
            "text": text,
            "clipped": clipped,
        })
    });
    Ok(json!({
        "action": spec.action.as_str(),
        "item_key": spec.item_key,
        "issue_id": spec.issue_id,
        "reason": spec.reason,
        "comment": spec.comment,
        "to_thread": spec.to_thread.as_str(),
        "thread_id": spec.thread_id,
        "source": text_of(&raw, "source"),
        "review_via": text_of(&raw, "review_via"),
        "would_accept": raw.get("would_accept") == Some(&Value::Bool(true)),
        "exec_preview": exec.map(|e| json!({
            "silent": e.get("silent") == Some(&Value::Bool(true)),
            "reason": text_of(e, "reason"),
        })),
        "preview": {
            "title": preview.map(|p| text_of(p, "title")).unwrap_or_default(),
            "from": preview.map(|p| text_of(p, "from")).unwrap_or_default(),
            "due_at": preview.and_then(|p| integer_of(p, "due_at")),
        },
        "message": message,
    }))
}

/// 成功回执的第一行。
pub(crate) fn done_receipt(spec: &ActionSpec) -> String {
    match spec.action {
        Action::Accept => format!("accept to_thread={}", spec.to_thread.as_str()),
        other => other.as_str().to_owned(),
    }
}

/// 失败回执：`CODE: 说明`；说明为空或与码相同时只写码。
pub(crate) fn failed_receipt(code: &str, detail: &str) -> String {
    if detail.is_empty() || detail == code {
        code.to_owned()
    } else {
        format!("{code}: {detail}")
    }
}

/// 在成功回执后按行追加：留言没发出的码、实际发出的留言。
pub(crate) fn with_message(receipt: String, text: &str, failed_code: &str) -> String {
    let mut lines = vec![receipt];
    if !failed_code.is_empty() {
        lines.push(format!("message_failed: {failed_code}"));
    }
    if !text.trim().is_empty() {
        lines.push(format!("message: {text}"));
    }
    lines.join("\n")
}

/// 待接那一条的 key：`<来源>:<原始 id>`，两段都不能空。
pub(crate) fn split_key(key: &str) -> Option<(&str, &str)> {
    let (source, raw) = key.split_once(':')?;
    (!source.is_empty() && !raw.is_empty()).then_some((source, raw))
}

#[cfg(test)]
#[path = "task_action_tests.rs"]
mod tests;
