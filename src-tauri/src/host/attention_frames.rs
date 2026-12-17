//! 提醒事件源读流帧的那一层：帧类型与字段名、取字段、待审批 / 提问的 need 拆解。
//! 状态机在 `attention.rs`，方案确认在 `attention_plan.rs`。
use std::collections::BTreeMap;

use serde_json::Value;

use super::attention::{
    AttentionKind, NEED_APPROVAL_PREFIX, NEED_QUESTION_PREFIX, PARAM_QUESTION,
    PARAM_TEXT_MAX_CHARS, PARAM_TOOL_NAME,
};

/// 流帧类型与字段（sidecar `app/api/agent/sse.py`、前端 `agentSseEvents.ts` 同值）。
pub(super) const TOOL_PERMISSION_REQUEST: &str = "tool_permission_request";
pub(super) const ASK_USER_QUESTION: &str = "ask_user_question";
pub(super) const TODO_UPDATE: &str = "todo_update";
pub(super) const AWAIT_USER_CONFIRM: &str = "await_user_confirm";
pub(super) const PLAN_EXECUTE_STARTED: &str = "plan_execute_started";
pub(super) const PLAN_ID: &str = "plan_id";
const APPROVAL_ID: &str = "approval_id";
const QUESTION_ID: &str = "question_id";
const TOOL_NAME: &str = "tool_name";
const QUESTION: &str = "question";
const QUESTIONS: &str = "questions";
const TODOS: &str = "todos";
const STATUS: &str = "status";
const TODO_COMPLETED: &str = "completed";
/// 去重键前缀（同前端口径 `approval:<id>` / `question:<id>`）。
const DEDUPE_APPROVAL: &str = "approval";
const DEDUPE_QUESTION: &str = "question";

/// 非空字符串字段。
pub(super) fn str_field<'a>(frame: &'a Value, key: &str) -> Option<&'a str> {
    frame
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

fn clip(text: &str) -> String {
    let trimmed = text.trim();
    match trimmed.char_indices().nth(PARAM_TEXT_MAX_CHARS) {
        Some((cut, _)) => format!("{}…", &trimmed[..cut]),
        None => trimmed.to_owned(),
    }
}

/// `todo_update` 的清单非空且每一项都是 completed（前端 `turnTodosAllCompleted`）。
pub(super) fn todos_all_completed(frame: &Value) -> bool {
    frame
        .get(TODOS)
        .and_then(Value::as_array)
        .is_some_and(|todos| {
            !todos.is_empty()
                && todos
                    .iter()
                    .all(|todo| todo.get(STATUS).and_then(Value::as_str) == Some(TODO_COMPLETED))
        })
}

/// 提问的第一题原文：单题帧带 `question`，批量帧带 `questions[0].question`。
fn first_question(frame: &Value) -> Option<&str> {
    str_field(frame, QUESTION).or_else(|| {
        frame
            .get(QUESTIONS)
            .and_then(Value::as_array)
            .and_then(|items| items.first())
            .and_then(|item| str_field(item, QUESTION))
    })
}

/// 一个待审批 / 提问。
pub(super) struct Need {
    pub(super) kind: AttentionKind,
    pub(super) need_id: String,
    pub(super) dedupe_key: String,
    pub(super) params: BTreeMap<String, String>,
}

/// `kind` 是 [`TOOL_PERMISSION_REQUEST`] 或 [`ASK_USER_QUESTION`]；缺 id 时 `None`。
pub(super) fn need_of(kind: &str, frame: &Value) -> Option<Need> {
    use AttentionKind::{ApprovalPending, QuestionPending};
    let mut params = BTreeMap::new();
    let (kind, prefix, dedupe, id) = if kind == TOOL_PERMISSION_REQUEST {
        if let Some(tool) = str_field(frame, TOOL_NAME) {
            params.insert(PARAM_TOOL_NAME.to_owned(), clip(tool));
        }
        let id = str_field(frame, APPROVAL_ID)?;
        (ApprovalPending, NEED_APPROVAL_PREFIX, DEDUPE_APPROVAL, id)
    } else {
        if let Some(question) = first_question(frame) {
            params.insert(PARAM_QUESTION.to_owned(), clip(question));
        }
        let id = str_field(frame, QUESTION_ID)?;
        (QuestionPending, NEED_QUESTION_PREFIX, DEDUPE_QUESTION, id)
    };
    Some(Need {
        kind,
        need_id: format!("{prefix}{id}"),
        dedupe_key: format!("{dedupe}:{id}"),
        params,
    })
}
