//! 轮次跑着时终端里的人插手：回审批卡（`turn.approve`）、答提问卡（`turn.answer`）、
//! 中止（`turn.abort`，以及连接断开时中止它起的轮次）。
//!
//! 都直接调图形版同一批宿主命令（`agent_submit_tool_approval` / `agent_submit_question_answer`
//! / `agent_abort_stream`），发一轮本身在 [`super::turn`]。

use serde_json::{json, Value};

use super::connection::Connection;
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::secret_cards;
use super::text::{keys, localized};
use super::LOG_TARGET;
use crate::commands::agent::abort::agent_abort_stream_inner;
use crate::commands::agent::hitl::{
    agent_submit_question_answer_inner, agent_submit_tool_approval_inner,
};
use crate::mobile::business::HitlSettled;

/// 审批范围：只这一次 / 本对话同类都放行 / 本轮全部放行（与 sidecar `session_scope` 同名）。
const SCOPE_ONCE: &str = "once";
const SCOPE_CATEGORY: &str = "category";
const SCOPE_TURN: &str = "turn";

fn missing_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, keys::MISSING_PARAM, &[("name", name)])
}

pub(super) async fn approve(params: &Value) -> BridgeResult {
    let approval_id = required_str(params, "approval_id")?.to_owned();
    let approved = params
        .get("approved")
        .and_then(Value::as_bool)
        .ok_or_else(|| missing_param("approved"))?;
    let tool_name = super::protocol::optional_str(params, "tool_name").map(str::to_owned);
    let scope = super::protocol::optional_str(params, "scope").unwrap_or(SCOPE_ONCE);
    let (session_wide, session_scope) = match scope {
        SCOPE_ONCE => (false, None),
        SCOPE_CATEGORY | SCOPE_TURN => (true, Some(scope.to_owned())),
        other => {
            return Err(localized(
                codes::BAD_REQUEST,
                keys::BAD_APPROVAL_SCOPE,
                &[("scope", other)],
            ))
        }
    };
    let result = agent_submit_tool_approval_inner(
        crate::host::app_state(),
        approval_id.clone(),
        approved,
        tool_name,
        Some(session_wide && approved),
        session_scope,
        None,
    )
    .await?;
    // 手机随行（纯终端宿主）合成的审批卡跟着改状态，手机上的待处理项随之关闭。
    crate::mobile::business::hitl_settled(HitlSettled::Approval {
        approval_id: &approval_id,
        approved,
        accepted: accepted(&result),
    });
    Ok(result)
}

/// sidecar 回 `{success}`：为假表示它已经不等这张卡了。
fn accepted(result: &Value) -> bool {
    result.get("success").and_then(Value::as_bool) == Some(true)
}

/// `answers` 是 `[{question_id, selected: [选项文字], free_text}]`，转成 sidecar 要的 JSON 串。
/// 本连接登记过的密钥题先经 [`secret_cards::merge`] 收口（换成登记表里的标记）。
pub(super) async fn answer(conn: &Connection, params: &Value) -> BridgeResult {
    let question_id = required_str(params, "question_id")?.to_owned();
    let answers = params
        .get("answers")
        .filter(|value| value.is_array())
        .cloned()
        .ok_or_else(|| missing_param("answers"))?;
    let answers = secret_cards::merge(conn, &question_id, answers)?;
    let result = submit_answer(&question_id, answers).await?;
    // sidecar 没收下（如旧 sidecar 不认 `frontend_unsupported`）时卡还开着：登记留着，客户端会再答。
    if secret_cards::accepted(&result) {
        secret_cards::answered(conn, &question_id, true);
    }
    Ok(result)
}

/// 交答案（已是 sidecar 要的 `[{question_id, selected, free_text}]`）并告诉手机侧这张卡答了。
/// 不经终端连接：手机作答（[`super::host_api::answer`]）没有本连接的密钥题登记，直接走这里。
pub(super) async fn submit_answer(question_id: &str, answers: Value) -> BridgeResult {
    if !answers.is_array() {
        return Err(missing_param("answers"));
    }
    let body = json!({ "answers": answers }).to_string();
    let state = crate::host::app_state();
    let result =
        agent_submit_question_answer_inner(state, question_id.to_owned(), body.clone()).await?;
    crate::mobile::business::hitl_settled(HitlSettled::Answer {
        question_id,
        answer: &body,
        accepted: accepted(&result),
    });
    Ok(result)
}

pub(super) async fn abort(params: &Value) -> BridgeResult {
    let stream_id = required_str(params, "stream_id")?;
    let state = crate::host::app_state();
    let result = agent_abort_stream_inner(state, Some(stream_id.to_owned()), None).await?;
    serde_json::to_value(result).map_err(|e| BridgeError::bad_request(e.to_string()))
}

/// 连接断开时停掉它起的轮次；失败只记日志。
pub(super) async fn abort_stream(stream_id: &str) {
    let state = crate::host::app_state();
    if let Err(error) = agent_abort_stream_inner(state, Some(stream_id.to_owned()), None).await {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "tui turn abort failed");
    }
}
