//! 手机确认同事卡（`colleague.submit`）与表单推送（同事三线接口 §6）。
//!
//! 提交帧只在宿主核对（能力、token、状态、截止时间、动作、收件人），不发 `mobile_inbound`。核对通过
//! 就把卡锁给这台手机，发 `mobile_colleague_confirmed` 让前端走桌面同一条发送链路；前端执行完调
//! `mobile_colleague_settle`，宿主再按提交帧 id 回执这台手机（见 [`deliver`]）。
//! 本进程没有界面窗口（纯终端宿主，见 [`super::business::window_present`]）时转发卡、派待办卡都由宿主
//! 执行（[`super::colleague_phone_exec`]），按结果回执这台手机；有窗口但事件发不出去的、宿主上下文还没
//! 就绪的，放回锁并回 `desktop_unavailable`。
use super::colleague_confirm::{close_reason, code, registry, Armed, PhoneSubmit, Settled, Submit};
use super::colleague_confirm_card::{closed_body, form_body};
use super::events::MobileColleagueConfirmedPayload;
use super::link::Link;
use super::protocol::{types, Caps, Frame};
use super::service::{now_ms, SERVICE};
use crate::ipc::constants::events;
use crate::state::AccountScopePhase;
use crate::tui_bridge::collab_codes;

const LOG_TARGET: &str = "mobile_colleague";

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

/// 会话开始（已放进 `SERVICE.sessions` 之后）：登记能力，并给有能力的手机补推仍待确认的表单。
pub(super) fn session(device_id: &str, conn_id: u64, caps: Caps) -> SessionCaps {
    let open = {
        let mut reg = registry();
        reg.session_opened(device_id, conn_id, caps.colleague_confirm);
        if caps.colleague_confirm {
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

/// 只推给声明了 `colleague_confirm` 的会话；`device = None` 为全部有能力的手机。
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
    push_capable(device, &Frame::new(types::COLLEAGUE_FORM, body));
}

pub(super) fn push_closed(need_id: &str, reason: &str) {
    let body = closed_body(need_id, reason);
    push_capable(None, &Frame::new(types::COLLEAGUE_FORM_CLOSED, body));
}

/// 给手机的固定说明；不拼接任何来自输入或底层错误的文字。
fn message_of(code: &str) -> &'static str {
    match code {
        code::UNSUPPORTED => "colleague confirmation is not enabled for this session",
        code::CARD_INVALID => "the card is no longer valid",
        code::RECIPIENTS_UNRESOLVED => "some recipients must be picked on the desktop",
        code::SEND_FAILED => "the desktop could not complete it, try again",
        code::ALREADY_RESOLVED => "the card was already answered",
        code::EXPIRED => "the card has expired",
        code::BUSY => "the card is being handled elsewhere",
        code::DESKTOP_UNAVAILABLE => "desktop window is not ready",
        collab_codes::NOT_ENTERPRISE => "switch to an enterprise account on the computer first",
        collab_codes::REAL_NAME_REQUIRED => "complete real-name verification first",
        collab_codes::RATE_LIMITED => "too many requests, try again later",
        _ => "bad request",
    }
}

pub(super) fn reject_frame(frame_id: &str, code: &str) -> Frame {
    Frame::ack_err(frame_id, code, message_of(code))
}

/// 前端执行完之后回给提交那台手机的回执。
pub(super) fn ack_frame(phone: &PhoneSubmit, result: Result<&str, &str>) -> Frame {
    match result {
        Ok(outcome) => Frame::ack_ok(&phone.frame_id, serde_json::json!({ "outcome": outcome })),
        Err(code) => reject_frame(&phone.frame_id, code),
    }
}

/// 同步核对，通过即把卡锁给这台手机；返回登记内容和手机改过的留言。
pub(super) fn begin(device_id: &str, frame: &Frame) -> Result<(Armed, Submit), &'static str> {
    if !registry().capable(device_id) {
        return Err(code::UNSUPPORTED);
    }
    if frame.id.is_empty() {
        return Err(code::BAD_REQUEST);
    }
    let submit = Submit::parse(&frame.body)?;
    let phone = PhoneSubmit {
        device_id: device_id.to_owned(),
        frame_id: frame.id.clone(),
    };
    let armed = registry().begin_phone(&submit, phone, now_ms())?;
    Ok((armed, submit))
}

/// 登记时的账号作用域在手机确认时不再有效。
pub(super) enum StaleScope {
    /// 桌面正在切换账号：锁已放回，回 `busy` 让手机稍后再试。
    Switching,
    /// 已切到别的账号：这张卡按 `scope_changed` 了结，手机收到 `need_already_resolved`。
    Changed(Settled),
}

/// 发事件前核对账号作用域：前端用当前账号发送，切过账号后不能替旧账号的卡发出去。
pub(super) fn guard_scope(armed: &Armed, switching: bool, current: bool) -> Result<(), StaleScope> {
    let need_id = &armed.card.need_id;
    if switching {
        registry().release_phone(need_id);
        return Err(StaleScope::Switching);
    }
    if current {
        return Ok(());
    }
    let settled = registry().settle(need_id, Some(close_reason::SCOPE_CHANGED));
    Err(StaleScope::Changed(settled))
}

pub(super) fn payload_of(armed: &Armed, note: Option<String>) -> MobileColleagueConfirmedPayload {
    MobileColleagueConfirmedPayload {
        need_id: armed.card.need_id.clone(),
        conversation_id: armed.card.conversation_id.clone(),
        kind: armed.card.kind,
        note,
    }
}

/// 会话读循环收到 `colleague.submit`；返回 `false` 表示要断开（回执发送失败）。
/// 核对通过时先不回执：等前端执行完、`mobile_colleague_settle` 时再回；没有窗口时等宿主执行完再回。
pub(super) async fn on_submit(device_id: &str, ws: &mut Link, frame: Frame) -> bool {
    let (armed, submit) = match begin(device_id, &frame) {
        Ok(found) => found,
        Err(code) => {
            tracing::info!(target: LOG_TARGET, frame_id = %frame.id, code, "colleague submit refused");
            return ws.send(reject_frame(&frame.id, code)).await;
        }
    };
    let need_id = armed.card.need_id.clone();
    let state = crate::host::app_state();
    let switching = state.account_scope_phase() != AccountScopePhase::Idle;
    let current = state.account_scope_token_is_current(&armed.scope);
    match guard_scope(&armed, switching, current) {
        Ok(()) => {}
        Err(StaleScope::Switching) => return ws.send(reject_frame(&frame.id, code::BUSY)).await,
        Err(StaleScope::Changed(settled)) => {
            tracing::info!(target: LOG_TARGET, need_id = %need_id, "card dropped after account switch");
            deliver(&need_id, Some(close_reason::SCOPE_CHANGED), settled);
            return true;
        }
    }
    let delivered = if super::business::window_present() {
        crate::host::emit(
            events::MOBILE_COLLEAGUE_CONFIRMED,
            payload_of(&armed, submit.note),
        )
        .is_ok()
    } else {
        super::team_phone_exec::run_on_host(device_id, &frame.id, &armed, submit.note)
    };
    if !delivered {
        registry().release_phone(&need_id);
        tracing::warn!(target: LOG_TARGET, need_id = %need_id, "desktop window did not take it");
        return ws
            .send(reject_frame(&frame.id, code::DESKTOP_UNAVAILABLE))
            .await;
    }
    tracing::info!(target: LOG_TARGET, need_id = %need_id, kind = ?armed.card.kind, "confirmed on phone");
    true
}

/// `mobile_colleague_settle` 之后：先回执在等的那台手机，再让其余手机收起表单。
pub(super) fn deliver(need_id: &str, reason: Option<&str>, settled: Settled) {
    if let Some((phone, result)) = &settled.phone_ack {
        SERVICE.push(Some(&phone.device_id), &ack_frame(phone, *result));
    }
    if let (true, Some(reason)) = (settled.notify_closed, reason) {
        push_closed(need_id, reason);
    }
}

#[cfg(test)]
#[path = "colleague_confirm_flow_tests.rs"]
mod tests;
