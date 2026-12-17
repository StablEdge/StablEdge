//! 确认卡的桥方法（方案 C t1f）：`question.confirm.prepare` 看卡，`question.confirm` 确认或取消。
//!
//! 只做包装：登记、执行、作答都在 `crate::confirm_cards`。本连接那一轮的提问帧经 [`observe`] 登记
//! （[`super::turn`] 转帧前调），一轮结束时 [`forget_turn`] 清掉这一轮还没动过的卡。方法名、错误码、
//! 能力串在 `protocol::confirm`。判拒的文案走 `tui.json` 的 `confirm.*` 与 `bridge.collab.*`（[`keys`]），客户端按自己的语言渲染。
//!
//! 有宿主状态时 `prepare` 由宿主补全卡面（转发卡读对话、查同事目录，派发卡给只有名字的同事列匹配），
//! 没有（单测）时只规整题面。转发卡发不出去时不作答（[`Refusal::Retryable`]），这里映射成 `SHARE_*` /
//! `TUI_BRIDGE_COLLAB_*`。

use std::sync::Arc;

use serde_json::{json, Value};

use super::connection::Connection;
use super::protocol::confirm::{codes, methods};
use super::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use super::text;
use crate::collab_types::gate::Gate;
use crate::confirm_cards::{self, AppHost, Card, Decision, Refusal, Reply, Retry};

const PARAM_QUESTION_ID: &str = "question_id";
const PARAM_SUB_ID: &str = "sub_id";
const PARAM_DECISION: &str = "decision";
const PARAM_EDITS: &str = "edits";
const DECISION_CONFIRM: &str = "confirm";
const DECISION_CANCEL: &str = "cancel";

/// 判拒文案的语言键：复用终端确认卡自己的 `confirm.*`（`tui/src/confirm_cards.rs` 的 `after_error`），
/// 参数名也一样，第三方客户端看到的和本终端一致。
mod keys {
    pub const NOT_FOUND: &str = "tui:confirm.notFound";
    pub const UNSUPPORTED_KIND: &str = "tui:confirm.unsupportedKind";
    pub const BUSY: &str = "tui:confirm.busy";
    /// `{{marker}}`。
    pub const ALREADY_RESOLVED: &str = "tui:confirm.alreadyResolved";
    pub const BUSY_PHONE: &str = "tui:confirm.busyPhone";
    /// `{{field}}`。
    pub const FIELDS_INVALID: &str = "tui:confirm.fieldsInvalid";
    pub const SCOPE_CHANGED: &str = "tui:confirm.scopeChanged";
    /// `{{names}}`：按 [`super::NAME_SEPARATOR`] 连起来的同事名。
    pub const RECIPIENTS_UNRESOLVED: &str = "tui:confirm.unresolved";
    /// `{{receipt}}`。
    pub const ANSWER_LATE: &str = "tui:confirm.answerLate";
    /// 转发卡：`{{bytes}}`、`{{max}}`。
    pub const SHARE_TOO_LARGE: &str = "tui:bridge.collab.tooLarge";
    pub const SHARE_SOURCE_MISSING: &str = "tui:bridge.collab.sourceMissing";
    pub const SHARE_SEND_FAILED: &str = "tui:bridge.collab.sendFailed";
}

/// 同终端 `secret_cards::NAME_SEPARATOR`。
const NAME_SEPARATOR: &str = ", ";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    method == methods::QUESTION_CONFIRM_PREPARE || method == methods::QUESTION_CONFIRM
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    let question_id = required_str(params, PARAM_QUESTION_ID)?;
    let sub_id = optional_str(params, PARAM_SUB_ID);
    let edits = params.get(PARAM_EDITS).cloned().unwrap_or(Value::Null);
    if method == methods::QUESTION_CONFIRM_PREPARE {
        let Some(state) = crate::host::try_app_state() else {
            return confirm_cards::prepare(&conn.cards, question_id, sub_id).map_err(refusal_error);
        };
        let host = AppHost::new(state);
        return confirm_cards::prepare_with(&conn.cards, &host, question_id, sub_id, &edits)
            .await
            .map_err(refusal_error);
    }
    let decision = decision_of(params)?;
    let host = AppHost::new(crate::host::app_state());
    let reply = confirm_cards::confirm(&conn.cards, &host, question_id, sub_id, decision, &edits)
        .await
        .map_err(refusal_error)?;
    Ok(reply_json(&reply))
}

fn decision_of(params: &Value) -> Result<Decision, BridgeError> {
    match required_str(params, PARAM_DECISION)? {
        DECISION_CONFIRM => Ok(Decision::Confirm),
        DECISION_CANCEL => Ok(Decision::Cancel),
        _ => Err(text::localized(
            super::protocol::codes::BAD_REQUEST,
            super::mode::keys::BAD_PARAM,
            &[("name", PARAM_DECISION)],
        )),
    }
}

fn reply_json(reply: &Reply) -> Value {
    json!({
        "marker": reply.outcome.marker,
        "receipt": reply.outcome.receipt,
        "submitted": true,
        "accepted": reply.accepted,
        "metadata_saved": reply.metadata_saved,
    })
}

/// 转发卡没发出去（没作答，卡回到待确认）。
fn retry_error(retry: Retry) -> BridgeError {
    match retry {
        Retry::TooLarge { bytes, max_bytes } => {
            let (shown, max) = (bytes.to_string(), max_bytes.to_string());
            let params = [("bytes", shown.as_str()), ("max", max.as_str())];
            text::localized(codes::SHARE_TOO_LARGE, keys::SHARE_TOO_LARGE, &params)
                .with_field("bytes", bytes)
                .with_field("max_bytes", max_bytes)
        }
        Retry::SourceMissing { thread_id } => {
            text::localized(codes::SHARE_SOURCE_MISSING, keys::SHARE_SOURCE_MISSING, &[])
                .with_field("thread_id", thread_id)
        }
        Retry::SendFailed { detail, retryable } => {
            text::localized(codes::SHARE_SEND_FAILED, keys::SHARE_SEND_FAILED, &[])
                .with_field("detail", detail)
                .with_field("retryable", retryable)
        }
        Retry::NotEnterprise => super::collab_gate::gate_error(Gate::NotEnterprise),
        Retry::RealNameRequired => super::collab_gate::gate_error(Gate::RealNameRequired),
        Retry::RateLimited => super::collab_gate::gate_error(Gate::RateLimited),
    }
}

/// 判拒 → 桥错误（`collab.share.summary` 也用）。
pub(super) fn refusal_error(refusal: Refusal) -> BridgeError {
    let plain = |code: &str, key: &str| text::localized(code, key, &[]);
    match refusal {
        Refusal::NotFound => plain(codes::NOT_FOUND, keys::NOT_FOUND),
        Refusal::UnsupportedKind => plain(codes::UNSUPPORTED_KIND, keys::UNSUPPORTED_KIND),
        Refusal::Busy => plain(codes::BUSY, keys::BUSY),
        Refusal::AlreadyResolved { marker } => {
            let error = text::localized(
                codes::ALREADY_RESOLVED,
                keys::ALREADY_RESOLVED,
                &[("marker", marker.as_str())],
            );
            error.with_field("marker", marker)
        }
        Refusal::BusyPhone => plain(codes::BUSY_PHONE, keys::BUSY_PHONE),
        Refusal::FieldsInvalid(field) => {
            let error = text::localized(
                codes::FIELDS_INVALID,
                keys::FIELDS_INVALID,
                &[("field", field.as_str())],
            );
            error.with_field("field", field)
        }
        Refusal::ScopeChanged => plain(codes::SCOPE_CHANGED, keys::SCOPE_CHANGED),
        Refusal::RecipientsUnresolved(names) => {
            let joined = names.join(NAME_SEPARATOR);
            let error = text::localized(
                codes::RECIPIENTS_UNRESOLVED,
                keys::RECIPIENTS_UNRESOLVED,
                &[("names", joined.as_str())],
            );
            error.with_field("unresolved", names)
        }
        Refusal::AnswerLate { outcome, detail } => {
            let error = text::localized(
                codes::ANSWER_LATE,
                keys::ANSWER_LATE,
                &[("receipt", outcome.receipt.as_str())],
            );
            error
                .with_field("marker", outcome.marker)
                .with_field("receipt", outcome.receipt)
                .with_field("detail", detail)
        }
        Refusal::Retryable(retry) => retry_error(retry),
    }
}

/// 本连接那一轮的一帧：是提问帧且带这三类卡时登记；其余帧什么都不做。
pub(super) fn observe(conn: &Connection, stream_id: &str, thread_id: &str, frame: &Value) {
    let observed = confirm_cards::cards_in(frame);
    if observed.is_empty() {
        return;
    }
    let scope = crate::host::try_app_state().and_then(|state| state.issue_account_scope_token());
    let mut cards = conn.cards.lock().unwrap_or_else(|e| e.into_inner());
    for card in observed {
        cards.observe(Card::new(card, scope.clone(), thread_id, stream_id));
    }
}

/// 一轮结束：清掉这一轮还没动过的卡。
pub(super) fn forget_turn(conn: &Connection, stream_id: &str) {
    conn.cards
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .forget_stream(stream_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(questions: Value) -> Value {
        json!({ "type": "ask_user_question", "question_id": "Q1", "questions": questions })
    }

    fn dispatch_card() -> Value {
        json!({ "id": "d", "input_kind": "task_dispatch_confirm", "task_dispatch": { "title": "t" } })
    }

    #[tokio::test]
    async fn observed_card_can_be_prepared_and_turn_end_drops_it() {
        let (conn, _rx) = Connection::detached();
        observe(&conn, "s", "t", &frame(json!([dispatch_card()])));
        let params = json!({ "question_id": "Q1" });
        let view = dispatch(&conn, methods::QUESTION_CONFIRM_PREPARE, &params)
            .await
            .unwrap();
        assert_eq!(view["kind"], "task_dispatch");
        assert_eq!(view["state"], "open");
        assert_eq!(view["card"]["title"], "t");
        forget_turn(&conn, "s");
        let gone = dispatch(&conn, methods::QUESTION_CONFIRM_PREPARE, &params).await;
        assert_eq!(gone.unwrap_err().code, codes::NOT_FOUND);
    }

    // 个人版没有转发卡（`confirm_cards::frame` 的单测钉住 Me 不登记 `share_confirm`）。
    #[cfg(not(feature = "me"))]
    #[tokio::test]
    async fn share_cards_are_observed_and_other_frames_ignored() {
        let (conn, _rx) = Connection::detached();
        let share = json!({
            "id": "a",
            "input_kind": "share_confirm",
            "share": { "recipients": ["zhang"], "content_scope": "last_turn", "thread_id": "t" },
        });
        observe(&conn, "s", "t", &frame(json!([share])));
        let params = json!({ "question_id": "Q1" });
        let view = dispatch(&conn, methods::QUESTION_CONFIRM_PREPARE, &params)
            .await
            .unwrap();
        assert_eq!(view["kind"], "share");
        assert_eq!(view["card"]["recipient_names"], json!(["zhang"]));
        let text = json!({ "type": "text", "question_id": "Q2" });
        observe(&conn, "s", "t", &text);
        let params = json!({ "question_id": "Q2" });
        let missing = dispatch(&conn, methods::QUESTION_CONFIRM_PREPARE, &params).await;
        assert_eq!(missing.unwrap_err().code, codes::NOT_FOUND);
    }

    #[tokio::test]
    async fn bad_decision_is_bad_request() {
        let (conn, _rx) = Connection::detached();
        let params = json!({ "question_id": "Q1", "decision": "maybe" });
        let error = dispatch(&conn, methods::QUESTION_CONFIRM, &params).await;
        assert_eq!(
            error.unwrap_err().code,
            super::super::protocol::codes::BAD_REQUEST
        );
    }

    #[test]
    fn refusals_carry_their_fields() {
        let error = refusal_error(Refusal::RecipientsUnresolved(vec!["张三".to_owned()]));
        assert_eq!(error.code, codes::RECIPIENTS_UNRESOLVED);
        assert_eq!(error.detail.extra["unresolved"], json!(["张三"]));
        let late = refusal_error(Refusal::AnswerLate {
            outcome: confirm_cards::Outcome {
                marker: "task_action_done",
                receipt: "ok".to_owned(),
            },
            detail: "late".to_owned(),
        });
        assert_eq!(late.detail.extra["marker"], "task_action_done");
        assert_eq!(late.detail.extra["receipt"], "ok");
        let done = refusal_error(Refusal::AlreadyResolved {
            marker: "task_dispatched".to_owned(),
        });
        assert_eq!(done.code, codes::ALREADY_RESOLVED);
        assert_ne!(done.code, codes::BUSY);
    }

    #[test]
    fn share_retries_map_to_their_codes() {
        let large = refusal_error(Refusal::Retryable(Retry::TooLarge {
            bytes: 70_000,
            max_bytes: 65_536,
        }));
        assert_eq!(large.code, codes::SHARE_TOO_LARGE);
        assert_eq!(large.detail.extra["max_bytes"], 65_536);
        let failed = refusal_error(Refusal::Retryable(Retry::SendFailed {
            detail: "rejected".to_owned(),
            retryable: false,
        }));
        assert_eq!(failed.code, codes::SHARE_SEND_FAILED);
        assert_eq!(failed.detail.extra["retryable"], false);
        let collab = super::super::protocol::collab::codes::RATE_LIMITED;
        let limited = refusal_error(Refusal::Retryable(Retry::RateLimited));
        assert_eq!(limited.code, collab);
    }
}
