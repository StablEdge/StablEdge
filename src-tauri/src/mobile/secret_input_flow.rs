//! 手机提交密钥类卡片（`secret.submit`）与表单推送（docs/手机随行配对方案.md §6.22）。
//!
//! 全部在宿主里处理：提交帧不发 `mobile_inbound`、不进前端、不进日志。会话读循环只做同步核对，
//! 写入（令牌校验可能联网）`spawn` 出去，回执经 `SERVICE.push` 发回提交的那台手机。
use zeroize::Zeroize;

use super::events::MobileSecretResolvedPayload;
use super::link::Link;
use super::protocol::{types, Caps, Frame};
use super::secret_input::{close_reason, code, registry, Armed, CardKind};
use super::secret_input_card::{closed_body, form_body};
use super::secret_input_exec::{execute, marker_of, outcome_of};
use super::secret_input_submit::{Rejection, Submit, FIELD_PASSWORD, FIELD_VALUES};
use super::service::{now_ms, SERVICE};
use crate::ipc::constants::events;

const LOG_TARGET: &str = "mobile_secret";

/// 会话登记的手机能力；会话结束丢弃时注销（同一台手机重连时只注销自己这条连接）。
pub(super) struct SessionCaps {
    device_id: String,
    conn_id: u64,
}

impl Drop for SessionCaps {
    fn drop(&mut self) {
        registry().session_closed(&self.device_id, self.conn_id);
    }
}

/// 会话开始（已放进 `SERVICE.sessions` 之后）：登记能力，并给有能力的手机补推仍待填写的表单。
pub(super) fn session(device_id: &str, conn_id: u64, caps: Caps) -> SessionCaps {
    let open = {
        let mut reg = registry();
        reg.session_opened(device_id, conn_id, caps.secret_input);
        if caps.secret_input {
            reg.open_cards()
        } else {
            Vec::new()
        }
    };
    for armed in &open {
        push_form(Some(device_id), armed);
    }
    SessionCaps {
        device_id: device_id.to_owned(),
        conn_id,
    }
}

/// 只推给声明了 `secret_input` 的会话；`device = None` 为全部有能力的手机。
fn push_capable(device: Option<&str>, frame: &Frame) {
    let targets = match device {
        Some(id) => vec![id.to_owned()],
        None => registry().capable_devices(),
    };
    for id in targets.iter().filter(|id| registry().capable(id)) {
        SERVICE.push(Some(id), frame);
    }
}

pub(super) fn push_form(device: Option<&str>, armed: &Armed) {
    let body = form_body(&armed.card, &armed.token);
    push_capable(device, &Frame::new(types::SECRET_FORM, body));
}

pub(super) fn push_closed(need_id: &str, reason: &str) {
    let body = closed_body(need_id, reason);
    push_capable(None, &Frame::new(types::SECRET_FORM_CLOSED, body));
}

/// 给手机的固定说明；不拼接任何来自输入或底层错误的文字。
fn message_of(code: &str) -> &'static str {
    match code {
        code::UNSUPPORTED => "secret input is not enabled for this session",
        code::CARD_INVALID => "the card is no longer valid",
        code::ALREADY_RESOLVED => "the card was already answered",
        code::EXPIRED => "the card has expired",
        code::BUSY => "the card is being handled elsewhere",
        code::FIELDS_INVALID => "some fields are missing or invalid",
        code::SCOPE_CHANGED => "the desktop account changed",
        code::STORE_FAILED => "the desktop could not save the value",
        _ => "bad request",
    }
}

pub(super) fn reject_frame(frame_id: &str, rejection: &Rejection) -> Frame {
    let message = message_of(rejection.code);
    match &rejection.reason {
        Some(reason) => {
            let extra = serde_json::json!({ "reason": reason });
            Frame::ack_err_with(frame_id, rejection.code, message, &extra)
        }
        None => Frame::ack_err(frame_id, rejection.code, message),
    }
}

/// 解析完就把帧里的明文清零（帧本身随后丢弃）。
fn scrub(body: &mut serde_json::Value) {
    if let Some(serde_json::Value::String(password)) = body.get_mut(FIELD_PASSWORD) {
        password.zeroize();
    }
    if let Some(serde_json::Value::Object(values)) = body.get_mut(FIELD_VALUES) {
        for value in values.values_mut() {
            if let serde_json::Value::String(value) = value {
                value.zeroize();
            }
        }
    }
}

/// 同步核对：能力、帧格式、token、状态、截止时间、字段。通过即把卡锁给这台手机。
pub(super) fn begin(device_id: &str, frame: &mut Frame) -> Result<(Armed, Submit), Rejection> {
    let parsed = Submit::parse(&frame.body);
    scrub(&mut frame.body);
    if !registry().capable(device_id) {
        return Err(Rejection::new(code::UNSUPPORTED));
    }
    if frame.id.is_empty() {
        return Err(Rejection::new(code::BAD_REQUEST));
    }
    let submit = parsed?;
    let mut reg = registry();
    let armed = reg
        .begin_phone(&submit.need_id, &submit.token, now_ms())
        .map_err(Rejection::new)?;
    if let Err(rejection) = submit.check(&armed.card) {
        reg.finish_phone(&submit.need_id, false);
        return Err(rejection);
    }
    Ok((armed, submit))
}

/// 会话读循环收到 `secret.submit`；返回 `false` 表示要断开（回执发送失败）。
pub(super) async fn on_submit(device_id: &str, ws: &mut Link, mut frame: Frame) -> bool {
    match begin(device_id, &mut frame) {
        Err(rejection) => {
            tracing::info!(target: LOG_TARGET, frame_id = %frame.id, code = rejection.code, "secret submit refused");
            ws.send(reject_frame(&frame.id, &rejection)).await
        }
        Ok((armed, submit)) => {
            let (device_id, frame_id) = (device_id.to_owned(), frame.id.clone());
            crate::runtime::spawn_background(async move {
                finish(&device_id, &frame_id, armed, submit).await;
            });
            true
        }
    }
}

async fn finish(device_id: &str, frame_id: &str, armed: Armed, submit: Submit) {
    let state = crate::host::app_state();
    let result = execute(state, &armed, &submit).await;
    let kind = armed.card.kind;
    let username = (kind == CardKind::Credential).then(|| submit.username.trim().to_owned());
    drop(submit);
    let need_id = armed.card.need_id.as_str();
    registry().finish_phone(need_id, result.is_ok());
    if let Err(rejection) = result {
        tracing::info!(
            target: LOG_TARGET,
            need_id,
            code = rejection.code,
            reason = ?rejection.reason,
            "secret submit failed"
        );
        SERVICE.push(Some(device_id), &reject_frame(frame_id, &rejection));
        return;
    }
    let payload = MobileSecretResolvedPayload {
        need_id: need_id.to_owned(),
        conversation_id: armed.card.conversation_id.clone(),
        kind,
        outcome: outcome_of(kind).to_owned(),
        marker: marker_of(kind).to_owned(),
        username,
    };
    if crate::host::emit(events::MOBILE_SECRET_RESOLVED, payload).is_err() {
        tracing::warn!(target: LOG_TARGET, need_id, "desktop window did not take the resolution");
    }
    tracing::info!(target: LOG_TARGET, need_id, kind = ?kind, "secret card answered on phone");
    let body = serde_json::json!({ "outcome": outcome_of(kind) });
    SERVICE.push(Some(device_id), &Frame::ack_ok(frame_id, body));
    // 先回执再关表单：提交的那台手机先看到「已保存」，其它手机把表单收起。
    push_closed(need_id, close_reason::ANSWERED_ON_PHONE);
}
