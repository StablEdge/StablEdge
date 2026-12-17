//! 桥 → ACP 的翻译（纯函数，好单测；对齐稿 v1.1 §3 的表）：
//! - 一轮的 [`Update`] → `session/update`；`threads.messages` 的段 → `session/load` 的回放；
//! - 结局 → stopReason 或 JSON-RPC 错误；桥调用失败 → JSON-RPC 错误；
//! - 审批卡 → `session/request_permission` 和回来的选项 → `turn.approve`；
//! - 提问卡 → `elicitation/create`（form）和回来的表单 → `turn.answer`。

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::prompt::cut;
use super::rpc::{errors, RpcError, DATA_CODE_FIELD, DATA_MESSAGE_FIELD};
use super::schema::{
    Elicitation, ElicitationResponse, PermissionKind, PermissionOption, PlanEntry,
    RequestPermission, SessionUpdate, StopReason, TextContent, ToolCallContent, ToolCallUpdate,
    ToolKind, ToolStatus, ELICITATION_ACCEPT,
};
use crate::headless::client::CallError;
use crate::headless::codes::{classify, truncated, Category, HOST_LOST_CODE, TIMEOUT_CODE};
use crate::headless::turn::{Outcome, Todo, ToolCall, TurnResult, Update};
use crate::i18n::t;
use crate::prompts::{self, option_labels};
use crate::protocol::{codes, scopes};
use crate::summary::{parse_input, tool_summary};

/// 工具结果写进 `content` 的最多字节数（完整的在 `rawOutput`）。
const TOOL_OUTPUT_MAX: usize = 8 * 1024;
/// 回放里的工具调用没有原 id，按段序号编一个。
const REPLAY_TOOL_PREFIX: &str = "replay-";
/// 计划条目没有优先级，一律给中。
const PLAN_PRIORITY: &str = "medium";
/// 拒绝的选项 id（允许的三个直接用审批范围 `once` / `category` / `turn`）。
pub const OPTION_REJECT: &str = "reject";
const ELICITATION_FORM: &str = "form";

/// 工具名和 `action`（我方工具，不是供应商名）：定 ACP 的 `kind`。
mod tools {
    pub const TEXT_FILE: &str = "text_file";
    pub const TERMINAL: &str = "terminal";
    pub const SHELL: &str = "shell";
    pub const WEB_SEARCH: &str = "web_search";
    pub const FETCH_PAGE: &str = "fetch_page";
    pub const BROWSER: &str = "browser";
    pub const PDF_READ: &str = "pdf_read";
    pub const VIEW_IMAGE: &str = "view_image";
    pub const TODO_WRITE: &str = "todo_write";
    pub const ACTION: &str = "action";
    pub const CREATE: &str = "create";
    pub const MODIFY: &str = "modify";
    pub const SEARCH: &str = "search";
}

/// 桥上帧、段和应答的字段。
mod fields {
    pub const ROLE: &str = "role";
    pub const SEG_TYPE: &str = "seg_type";
    pub const TOOL_NAME: &str = "tool_name";
    pub const CONTENT: &str = "content";
    pub const APPROVAL_ID: &str = "approval_id";
    pub const TOOL_INPUT: &str = "tool_input";
    pub const TURN_WIDE: &str = "turn_wide_allowed";
    pub const APPROVED: &str = "approved";
    pub const SCOPE: &str = "scope";
    pub const ID: &str = "id";
    pub const QUESTION: &str = "question";
    pub const ALLOW_MULTIPLE: &str = "allow_multiple";
    pub const QUESTION_ID: &str = "question_id";
    pub const SELECTED: &str = "selected";
    pub const FREE_TEXT: &str = "free_text";
}

/// 段的取值。
const ROLE_USER: &str = "user";
const SEG_THINKING: &str = "thinking";
/// 计划条目的状态（规范封闭枚举）。
const PLAN_IN_PROGRESS: &str = "in_progress";
const PLAN_COMPLETED: &str = "completed";
const PLAN_PENDING: &str = "pending";

/// JSON Schema 的关键字（`requestedSchema`）。
mod schema_keys {
    pub const TYPE: &str = "type";
    pub const OBJECT: &str = "object";
    pub const STRING: &str = "string";
    pub const ARRAY: &str = "array";
    pub const PROPERTIES: &str = "properties";
    pub const ITEMS: &str = "items";
    pub const ENUM: &str = "enum";
    pub const TITLE: &str = "title";
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 按工具名（和 `action`）定 `kind`；查不到为 `other`。
pub fn tool_kind(name: &str, input: &Value) -> ToolKind {
    let input = parse_input(input);
    match (name, text(&input, tools::ACTION)) {
        (tools::TEXT_FILE, tools::CREATE | tools::MODIFY) => ToolKind::Edit,
        (tools::TEXT_FILE, tools::SEARCH) | (tools::WEB_SEARCH, _) => ToolKind::Search,
        (tools::TEXT_FILE | tools::PDF_READ | tools::VIEW_IMAGE, _) => ToolKind::Read,
        (tools::TERMINAL | tools::SHELL, _) => ToolKind::Execute,
        (tools::FETCH_PAGE | tools::BROWSER, _) => ToolKind::Fetch,
        (tools::TODO_WRITE, _) => ToolKind::Think,
        _ => ToolKind::Other,
    }
}

/// 工具调用的标题：终端版的一句人话摘要，摘不出来用工具名。
pub fn tool_title(name: &str, input: &Value) -> String {
    let summary = tool_summary(name, &parse_input(input));
    if summary.is_empty() {
        name.to_owned()
    } else {
        summary
    }
}

fn output_content(output: &str) -> Option<Vec<ToolCallContent>> {
    (!output.is_empty()).then(|| {
        vec![ToolCallContent::Content {
            content: TextContent::of(cut(output, TOOL_OUTPUT_MAX)),
        }]
    })
}

fn tool_start(call: &ToolCall) -> ToolCallUpdate {
    ToolCallUpdate {
        tool_call_id: call.call_id.clone(),
        title: Some(tool_title(&call.name, &call.input)),
        kind: Some(tool_kind(&call.name, &call.input)),
        status: Some(ToolStatus::InProgress),
        raw_input: (!call.input.is_null()).then(|| parse_input(&call.input)),
        ..ToolCallUpdate::default()
    }
}

/// 一轮里的一步 → `session/update`；审批卡、提问卡另走反向请求，撤回没有对应（忽略）。
/// `announced` 记已经发过 `tool_call` 的调用：只有结果的（被拦下）补发完整的 `tool_call`。
pub fn session_update(update: &Update, announced: &mut HashSet<String>) -> Option<SessionUpdate> {
    match update {
        Update::Text(delta) if !delta.is_empty() => Some(SessionUpdate::AgentMessageChunk {
            content: TextContent::of(delta.as_str()),
        }),
        Update::Thinking(delta) if !delta.is_empty() => Some(SessionUpdate::AgentThoughtChunk {
            content: TextContent::of(delta.as_str()),
        }),
        Update::ToolStart(call) => {
            announced.insert(call.call_id.clone());
            Some(SessionUpdate::ToolCall(tool_start(call)))
        }
        Update::ToolEnd(call) => {
            let output = call
                .output
                .as_ref()
                .map(crate::headless::turn::output_text)
                .unwrap_or_default();
            let status = if call.ok {
                ToolStatus::Completed
            } else {
                ToolStatus::Failed
            };
            let end = ToolCallUpdate {
                status: Some(status),
                content: output_content(&output),
                raw_output: call.output.clone().filter(|output| !output.is_null()),
                ..ToolCallUpdate::default()
            };
            if announced.insert(call.call_id.clone()) {
                let start = tool_start(call);
                return Some(SessionUpdate::ToolCall(ToolCallUpdate {
                    status: end.status,
                    content: end.content,
                    raw_output: end.raw_output,
                    ..start
                }));
            }
            Some(SessionUpdate::ToolCallUpdate(ToolCallUpdate {
                tool_call_id: call.call_id.clone(),
                ..end
            }))
        }
        Update::Todos(todos) => Some(SessionUpdate::Plan {
            entries: plan_entries(todos),
        }),
        _ => None,
    }
}

pub fn plan_entries(todos: &[Todo]) -> Vec<PlanEntry> {
    todos
        .iter()
        .map(|todo| PlanEntry {
            content: todo.content.clone(),
            priority: PLAN_PRIORITY.to_owned(),
            status: match todo.status.as_str() {
                PLAN_IN_PROGRESS => PLAN_IN_PROGRESS,
                PLAN_COMPLETED => PLAN_COMPLETED,
                _ => PLAN_PENDING,
            }
            .to_owned(),
        })
        .collect()
}

/// `threads.messages` 的 `segments` → 回放（按原顺序）：带工具名的段是已完成的工具调用，思考段是
/// 思考，用户段是用户消息，其余是 Agent 消息。正文最多 4000 字、没有工具入参（有损，接入文档写明）。
pub fn replay(segments: &Value) -> Vec<SessionUpdate> {
    let Some(list) = segments.as_array() else {
        return Vec::new();
    };
    list.iter()
        .enumerate()
        .filter_map(|(index, segment)| {
            let content = text(segment, fields::CONTENT);
            let tool = text(segment, fields::TOOL_NAME);
            if !tool.is_empty() {
                return Some(SessionUpdate::ToolCall(ToolCallUpdate {
                    tool_call_id: format!("{REPLAY_TOOL_PREFIX}{index}"),
                    title: Some(tool.to_owned()),
                    kind: Some(tool_kind(tool, &Value::Null)),
                    status: Some(ToolStatus::Completed),
                    content: output_content(content),
                    ..ToolCallUpdate::default()
                }));
            }
            if content.is_empty() {
                return None;
            }
            let chunk = TextContent::of(content);
            Some(if text(segment, fields::SEG_TYPE) == SEG_THINKING {
                SessionUpdate::AgentThoughtChunk { content: chunk }
            } else if text(segment, fields::ROLE) == ROLE_USER {
                SessionUpdate::UserMessageChunk { content: chunk }
            } else {
                SessionUpdate::AgentMessageChunk { content: chunk }
            })
        })
        .collect()
}

/// 一轮结束 → stopReason；失败（额度、实名、策略……）回错误。
pub fn finish(result: &TurnResult, cancelled: bool) -> Result<StopReason, RpcError> {
    if cancelled || result.outcome == Some(Outcome::Aborted) {
        return Ok(StopReason::Cancelled);
    }
    if result.outcome == Some(Outcome::Failed)
        && truncated(result.code.as_deref(), result.message.as_deref())
    {
        return Ok(StopReason::MaxTokens);
    }
    match result.outcome {
        Some(Outcome::Completed) => Ok(StopReason::EndTurn),
        _ => Err(turn_error(
            result.code.as_deref().unwrap_or_default(),
            result.message.as_deref().unwrap_or_default(),
        )),
    }
}

/// 一轮失败或 `turn.send` 被拒：按原码的类别给错误，`data` 带原码。
pub fn turn_error(code: &str, message: &str) -> RpcError {
    match classify(code) {
        Category::Auth => RpcError::new(errors::AUTH_REQUIRED, message).with_code(code),
        Category::BadRequest => RpcError::invalid_params(message).with_code(code),
        Category::Busy => RpcError::new(errors::INTERNAL, message).with_code(code),
        Category::Quota | Category::Denied | Category::Other => {
            RpcError::new(errors::TURN_FAILED, message)
                .with_data(json!({ DATA_CODE_FIELD: code, DATA_MESSAGE_FIELD: message }))
        }
    }
}

/// 建会话、列会话、改配置时桥调用失败。
pub fn setup_error(error: &CallError) -> RpcError {
    match error {
        CallError::Remote(remote) => {
            let message = remote.to_string();
            let error = match classify(&remote.code) {
                Category::Auth => RpcError::new(errors::AUTH_REQUIRED, message),
                Category::BadRequest => RpcError::invalid_params(message),
                _ if remote.code == codes::NOT_FOUND => RpcError::invalid_params(message),
                _ => RpcError::new(errors::INTERNAL, message),
            };
            error.with_code(&remote.code)
        }
        CallError::Lost { .. } => host_lost(),
        // ACP 的桥调用不设期限，按理到不了这里。
        CallError::Timeout => {
            RpcError::new(errors::INTERNAL, t("tui:acp.callTimedOut")).with_code(TIMEOUT_CODE)
        }
    }
}

pub fn host_lost() -> RpcError {
    RpcError::new(errors::INTERNAL, t("tui:exec.hostLost")).with_code(HOST_LOST_CODE)
}

/// 审批卡 → `session/request_permission`。`toolCallId` 用审批 id（卡上没有调用 id）。
pub fn permission_request(session_id: &str, frame: &Value) -> RequestPermission {
    let tool = text(frame, fields::TOOL_NAME);
    let input = frame
        .get(fields::TOOL_INPUT)
        .cloned()
        .unwrap_or(Value::Null);
    let option = |id: &str, key: &str, kind| PermissionOption {
        option_id: id.to_owned(),
        name: t(key),
        kind,
    };
    let mut options = vec![
        option(scopes::ONCE, "tui:acp.allowOnce", PermissionKind::AllowOnce),
        option(
            scopes::CATEGORY,
            "tui:acp.allowCategory",
            PermissionKind::AllowAlways,
        ),
    ];
    if frame[fields::TURN_WIDE].as_bool() == Some(true) {
        options.push(option(
            scopes::TURN,
            "tui:acp.allowTurn",
            PermissionKind::AllowAlways,
        ));
    }
    options.push(option(
        OPTION_REJECT,
        "tui:acp.reject",
        PermissionKind::RejectOnce,
    ));
    RequestPermission {
        session_id: session_id.to_owned(),
        tool_call: ToolCallUpdate {
            tool_call_id: text(frame, fields::APPROVAL_ID).to_owned(),
            title: Some(tool_title(tool, &input)),
            kind: Some(tool_kind(tool, &input)),
            status: Some(ToolStatus::Pending),
            raw_input: (!input.is_null()).then(|| parse_input(&input)),
            ..ToolCallUpdate::default()
        },
        options,
    }
}

/// IDE 选的项（取消、没选或不认识都按拒绝）→ `turn.approve` 的参数。
pub fn approve_params(frame: &Value, option_id: Option<&str>) -> Value {
    let turn_wide = frame[fields::TURN_WIDE].as_bool() == Some(true);
    let scope = match option_id {
        Some(scopes::ONCE) => Some(scopes::ONCE),
        Some(scopes::CATEGORY) => Some(scopes::CATEGORY),
        Some(scopes::TURN) if turn_wide => Some(scopes::TURN),
        _ => None,
    };
    json!({
        fields::APPROVAL_ID: frame[fields::APPROVAL_ID],
        fields::APPROVED: scope.is_some(),
        fields::TOOL_NAME: frame[fields::TOOL_NAME],
        fields::SCOPE: scope.unwrap_or(scopes::ONCE),
    })
}

fn question_key(question: &Value, index: usize) -> String {
    Some(text(question, fields::ID))
        .filter(|id| !id.is_empty())
        .map_or_else(|| index.to_string(), str::to_owned)
}

/// 提问卡里终端能答的题 → 表单；一道都没有时 `None`。凭据、确认卡这类不进表单（见 [`answers`]）。
pub fn elicitation(session_id: &str, questions: &[Value]) -> Option<Elicitation> {
    let mut properties = Map::new();
    let mut titles = Vec::new();
    for (index, question) in questions.iter().enumerate() {
        if prompts::needs_gui(question) {
            continue;
        }
        let title = text(question, fields::QUESTION);
        titles.push(title);
        let labels = option_labels(question);
        let property = if labels.is_empty() {
            json!({ schema_keys::TYPE: schema_keys::STRING, schema_keys::TITLE: title })
        } else if question[fields::ALLOW_MULTIPLE].as_bool() == Some(true) {
            json!({
                schema_keys::TYPE: schema_keys::ARRAY,
                schema_keys::TITLE: title,
                schema_keys::ITEMS: { schema_keys::TYPE: schema_keys::STRING, schema_keys::ENUM: labels },
            })
        } else {
            json!({ schema_keys::TYPE: schema_keys::STRING, schema_keys::TITLE: title, schema_keys::ENUM: labels })
        };
        properties.insert(question_key(question, index), property);
    }
    if properties.is_empty() {
        return None;
    }
    let message = match titles.as_slice() {
        [only] if !only.is_empty() => (*only).to_owned(),
        _ => t("tui:acp.questionsTitle"),
    };
    Some(Elicitation {
        session_id: session_id.to_owned(),
        mode: ELICITATION_FORM.to_owned(),
        message,
        requested_schema: json!({
            schema_keys::TYPE: schema_keys::OBJECT,
            schema_keys::PROPERTIES: properties,
        }),
    })
}

/// 每道题的作答（`turn.answer.answers`）。终端答不了的题同全屏界面（[`prompts::preset_for`]，
/// `unsupported` 为宿主有没有 `question.unsupported_marker`）；IDE 接受了表单就按表单填，
/// 否则（拒绝、取消、没有表单能力）回「没答」说明。
pub fn answers(
    questions: &[Value],
    response: Option<&ElicitationResponse>,
    unsupported: bool,
) -> Vec<Value> {
    let accepted = response
        .filter(|response| response.action == ELICITATION_ACCEPT)
        .map(|response| response.content.clone().unwrap_or_default());
    questions
        .iter()
        .enumerate()
        .map(|(index, question)| {
            if prompts::needs_gui(question) {
                return prompts::preset_for(question, unsupported);
            }
            let id = text(question, fields::ID);
            let Some(content) = &accepted else {
                return answer(id, Vec::new(), t("tui:acp.questionDeclined"));
            };
            let labels = option_labels(question);
            match content.get(&question_key(question, index)) {
                Some(Value::String(value)) if labels.contains(value) => {
                    answer(id, vec![value.clone()], String::new())
                }
                Some(Value::String(value)) => answer(id, Vec::new(), value.clone()),
                Some(Value::Array(items)) => {
                    let picked = items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    answer(id, picked, String::new())
                }
                Some(Value::Null) | None => answer(id, Vec::new(), String::new()),
                Some(other) => answer(id, Vec::new(), other.to_string()),
            }
        })
        .collect()
}

fn answer(question_id: &str, selected: Vec<String>, free_text: String) -> Value {
    json!({
        fields::QUESTION_ID: question_id,
        fields::SELECTED: selected,
        fields::FREE_TEXT: free_text,
    })
}

#[cfg(test)]
#[path = "translate_tests.rs"]
mod tests;
