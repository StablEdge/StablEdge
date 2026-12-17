//! S3 密钥卡登记（plan-c-t1b §3.2）：终端能用掩码表单处理的提问卡，由宿主收口作答。
//!
//! `turn.rs` 的 `absorb` 是这一轮所有帧唯一的经过点，在那里调 [`observe`]：提问帧里 `input_kind`
//! 属于 [`super::secret_card_kind::Kind`] 的每一道题登记一条（主键 `(question_id, sub_id = spec.id)`，
//! 只记名字、域名、主机等，不含任何值），外加登记时发的账号作用域令牌。登记表
//! （[`super::secret_cards_registry`]）挂在连接上，只有看到这张卡的连接能提交
//! （`question.secret_submit`，见 [`super::secret_cards_exec`]）；这一轮结束或连接断开时清掉（[`release`]）。
//! 只对协议版本不低于 `CLIENT_PROTOCOL_SECRET_CARDS` 的客户端登记，旧客户端的作答照旧原样转给
//! sidecar（对齐稿 §1.1）。
//!
//! `turn.answer` 收口（[`merge`]）：登记过的题只能回拒绝标记或 `frontend_unsupported`，且不带
//! `free_text`，否则 `SECRET_ANSWER_REJECTED`；转给 sidecar 前换成登记表里的标记，没了结的按拒绝。
//!
//! 手机抢答锁：宿主作答前 `mobile::secret_input::claim`，了结后 `settle`（需求 id 见 [`need_id`]）。

use serde_json::Value;

use super::connection::Connection;
use super::protocol::account::{codes, keys, CLIENT_PROTOCOL_SECRET_CARDS};
use super::protocol::BridgeError;
use super::text::localized;
use super::LOG_TARGET;

/// 提问帧的 `type`。
const QUESTION_FRAME: &str = "ask_user_question";
/// 手机抢答锁需求 id 的前缀（与 `mobile::secret_input` 同口径）。
const NEED_ID_PREFIX: &str = "q:";

/// 手机抢答锁的需求 id。
pub(super) fn need_id(question_id: &str) -> String {
    format!("{NEED_ID_PREFIX}{question_id}")
}

/// `absorb` 里每一帧调一次：提问帧登记密钥题。
pub(super) fn observe(conn: &Connection, stream_id: &str, thread_id: &str, frame: &Value) {
    if frame.get("type").and_then(Value::as_str) != Some(QUESTION_FRAME)
        || !conn.account.client_at_least(CLIENT_PROTOCOL_SECRET_CARDS)
    {
        return;
    }
    let scope = crate::host::app_state().issue_account_scope_token();
    let added = conn
        .account
        .secrets()
        .register(stream_id, thread_id, frame, scope);
    if added > 0 {
        tracing::debug!(target: LOG_TARGET, added, "tui secret questions registered");
    }
}

/// 一轮结束（`Some(stream_id)`）或连接断开（`None`）：收起卡片，放回抢过的手机端锁。
pub(super) fn release(conn: &Connection, stream_id: Option<&str>) {
    let claimed = conn.account.secrets().drain(stream_id);
    for question_id in claimed {
        let _ = crate::mobile::secret_input::settle(&need_id(&question_id), None);
    }
}

/// `turn.answer` 转给 sidecar 前收口（见模块说明）；`answers` 是客户端给的数组。
pub(super) fn merge(
    conn: &Connection,
    question_id: &str,
    answers: Value,
) -> Result<Value, BridgeError> {
    let items = answers.as_array().cloned().unwrap_or_default();
    match conn.account.secrets().merge(question_id, &items) {
        Ok(Some(merged)) => Ok(Value::Array(merged)),
        Ok(None) => Ok(answers),
        Err(()) => Err(localized(
            codes::SECRET_ANSWER_REJECTED,
            keys::SECRET_ANSWER_REJECTED,
            &[],
        )),
    }
}

/// 宿主或 `turn.answer` 已把整张卡交给 sidecar：收起登记的卡，告诉手机这张卡在本机答了
/// （sidecar 没收下时按过期了结）。
pub(super) fn answered(conn: &Connection, question_id: &str, accepted: bool) {
    // 没登记过、或没抢过手机端的锁：没有要了结的锁。
    if conn.account.secrets().remove(question_id) != Some(true) {
        return;
    }
    let reason = if accepted {
        crate::mobile::secret_input::close_reason::ANSWERED
    } else {
        crate::mobile::secret_input::close_reason::EXPIRED
    };
    let _ = crate::mobile::secret_input::settle(&need_id(question_id), Some(reason));
}

/// sidecar 的 `submit_answer` 应答里有没有收下（老 sidecar 不带 `success` 按收下）。
pub(super) fn accepted(reply: &Value) -> bool {
    reply.get("success").and_then(Value::as_bool) != Some(false)
}

#[cfg(test)]
#[path = "secret_cards_tests.rs"]
mod tests;
