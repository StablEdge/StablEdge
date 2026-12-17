//! `turn.send` 里和模式一起走的附带参数：方案上下文、Complex 续跑、显示文字、待办快照的
//! 解析与校验，以及把它们连同模式字段填进 `SendMessageRequest`。
//!
//! 模式本身（四种模式、签名映射、这一轮用哪个模式）在 [`super`]。

use serde_json::Value;

use super::{bad_param, keys, not_office, resolve, resolve_office, TurnMode};
use crate::commands::agent::request::{SendMessageRequest, TeamTurnRequest, TodoSnapshotRequest};
use crate::tui_bridge::protocol::{codes, optional_str, BridgeError};
use crate::tui_bridge::text::localized;

/// 待办快照最多几项（只防异常大包；图形版待办远到不了）。
pub(super) const MAX_TODOS: usize = 200;
/// 待办快照的状态（同 `TodoSnapshotRequest.status`、sidecar `todo_tool`）。
const TODO_STATUSES: [&str; 3] = ["pending", "in_progress", "completed"];
/// 办公室这一轮直接派给谁（`{direct_member_ids: [角色 id]}`，同 `TeamTurnRequest`）。
const PARAM_TEAM: &str = "team";

/// `turn.send` 里和模式一起走的参数（图形版 `sendDispatch.ts::startAgentStream` 的同名字段）。
#[derive(Clone, Debug)]
pub(in crate::tui_bridge) struct TurnOptions {
    pub mode: TurnMode,
    /// 执行 / 修订方案时的方案上下文，原样透传给 `plan_context`。
    pub plan_context: Option<Value>,
    /// 续跑中断的 Complex 方案；只许 `agent_complex`。
    pub harness_resume: bool,
    pub harness_plan_id: String,
    pub harness_revision: u64,
    /// 落库的用户气泡显示这句（如执行方案时），发给模型的仍是 `text`。
    pub display_text: Option<String>,
    /// 当前待办快照，原样透传给 `todos`（写进 head）。
    pub todos: Option<Vec<TodoSnapshotRequest>>,
    /// 办公室轮次的团队参数（只有 [`TurnMode::Team`] 有），原样填进 `team`，团队快照由宿主按绑定读。
    pub team: Option<TeamTurnRequest>,
}

fn optional_bool(params: &Value, key: &str) -> Result<bool, BridgeError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err(bad_param(key)),
    }
}

fn parse_todos(raw: Option<&Value>) -> Result<Option<Vec<TodoSnapshotRequest>>, BridgeError> {
    let Some(raw) = raw.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let items: Vec<TodoSnapshotRequest> =
        serde_json::from_value(raw.clone()).map_err(|_| bad_param("todos"))?;
    if items.len() > MAX_TODOS {
        let max = MAX_TODOS.to_string();
        return Err(localized(
            codes::BAD_REQUEST,
            keys::TOO_MANY_TODOS,
            &[("count", &max)],
        ));
    }
    if let Some(bad) = items
        .iter()
        .find(|t| !TODO_STATUSES.contains(&t.status.as_str()))
    {
        return Err(localized(
            codes::BAD_REQUEST,
            keys::BAD_TODO_STATUS,
            &[("status", &bad.status)],
        ));
    }
    Ok(Some(items))
}

fn parse_team(raw: Option<&Value>) -> Result<Option<TeamTurnRequest>, BridgeError> {
    match raw.filter(|v| !v.is_null()) {
        None => Ok(None),
        Some(raw) => serde_json::from_value(raw.clone())
            .map(Some)
            .map_err(|_| bad_param(PARAM_TEAM)),
    }
}

/// 读 `turn.send` 的模式与附带参数；`signature` 是对话当前记下的签名。只管没绑办公室的对话：
/// 带了 `team` 回 `TUI_BRIDGE_TEAM_NOT_OFFICE`（办公室走 [`parse_office_options`]）。
pub(in crate::tui_bridge) fn parse_options(
    params: &Value,
    signature: Option<&str>,
) -> Result<TurnOptions, BridgeError> {
    if params.get(PARAM_TEAM).is_some_and(|v| !v.is_null()) {
        return Err(not_office());
    }
    let mode = resolve(optional_str(params, "mode"), signature)?;
    with_mode(params, mode, None)
}

/// 办公室对话（绑了团队）：模式只能是团队（[`resolve_office`]），不带 `team` 时补
/// `{direct_member_ids: []}`，同图形版没 @ 人时也带空 team。成员对不对由调用方同步预校验。
/// 调用方是 `team/offices.rs`；StablEdge Me 不编办公室，只有单测调。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(in crate::tui_bridge) fn parse_office_options(
    params: &Value,
) -> Result<TurnOptions, BridgeError> {
    let mode = resolve_office(optional_str(params, "mode"))?;
    let team = parse_team(params.get(PARAM_TEAM))?.unwrap_or_default();
    with_mode(params, mode, Some(team))
}

/// 模式定了之后的附带参数。
fn with_mode(
    params: &Value,
    mode: TurnMode,
    team: Option<TeamTurnRequest>,
) -> Result<TurnOptions, BridgeError> {
    let harness_resume = optional_bool(params, "harness_resume")?;
    if harness_resume && mode != TurnMode::AgentComplex {
        return Err(localized(
            codes::BAD_REQUEST,
            keys::RESUME_NEEDS_COMPLEX,
            &[],
        ));
    }
    let display_text = match params.get("display_text") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if !text.trim().is_empty() => Some(text.clone()),
        Some(_) => return Err(bad_param("display_text")),
    };
    let harness_revision = match params.get("harness_revision") {
        None | Some(Value::Null) => 0,
        Some(value) => value
            .as_u64()
            .ok_or_else(|| bad_param("harness_revision"))?,
    };
    Ok(TurnOptions {
        mode,
        plan_context: params.get("plan_context").filter(|v| !v.is_null()).cloned(),
        harness_resume,
        harness_plan_id: optional_str(params, "harness_plan_id")
            .unwrap_or_default()
            .to_owned(),
        harness_revision,
        display_text,
        todos: parse_todos(params.get("todos"))?,
        team,
    })
}

impl TurnOptions {
    /// 填进请求：模式字段、方案上下文、续跑、待办（签名由宿主照这些字段再算一遍）。
    pub fn apply(&self, request: &mut SendMessageRequest) {
        request.chat_mode = Some(self.mode.chat_mode().to_owned());
        // 同图形版：续跑时 harness 强制为 true。
        request.harness = Some(self.mode == TurnMode::AgentComplex || self.harness_resume);
        request.mode_signature = self.mode.signature().to_owned();
        // 任务档的 `task_builder_context` 要读库、问 sidecar，由 `turn.rs` 发送前补上。
        if self.mode == TurnMode::Task {
            request.task_builder = Some(true);
        }
        request.harness_resume = self.harness_resume;
        if self.harness_resume {
            request.harness_plan_id = self.harness_plan_id.clone();
            request.harness_revision = self.harness_revision;
        }
        request.plan_context = self.plan_context.clone();
        request.todos = self.todos.clone();
        request.team = self.team.clone();
    }

    /// 落库的用户气泡：有 `display_text` 用它，否则用发给模型的原文。
    pub fn shown<'a>(&'a self, text: &'a str) -> &'a str {
        self.display_text.as_deref().unwrap_or(text)
    }
}
