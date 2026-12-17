//! 回执与发帧：处理完一条业务帧回 `ack`（同 `mobile_ack`），投影出来的帧推给手机（同
//! `mobile_push`）。回执码同 bridgeAck.ts `ACK`（docs/手机随行配对方案.md §6.4）。
//!
//! 侧栏分组帧（`business/organize.rs`）两种模式都在宿主处理，也用这里的回执，所以回执相关的
//! 几项对整个 `business` 可见。
use serde_json::{json, Value};
use tokio::sync::RwLockReadGuard;

use super::super::super::protocol::Frame;
use super::super::super::service::SERVICE;
use super::super::view::Outgoing;
use crate::commands::scope_guard::require_current_scope;
use crate::state::AppState;
use crate::tui_bridge::host_api::{RefusalKind, TurnRefusal};

pub(in crate::mobile::business) mod code {
    pub const BAD_REQUEST: &str = "bad_request";
    pub const NOT_FOUND: &str = "not_found";
    pub const BUSY: &str = "busy";
    pub const REJECTED: &str = "rejected";
    pub const FORBIDDEN: &str = "forbidden";
    pub const ALREADY_RESOLVED: &str = "need_already_resolved";
    pub const EXPIRED: &str = "need_expired";
    pub const UNSUPPORTED: &str = "unsupported";
    pub const INTERNAL: &str = "internal";
    pub const DESKTOP_UNAVAILABLE: &str = "desktop_unavailable";
}

/// 只进日志的内部码（`docs/error-codes.md` §71）：记下宿主上这次拒绝的具体原因，便于排查；
/// 回给手机的仍是 [`code`] 里手机已认识的线上码，协议不变。
pub(in crate::mobile::business) mod internal {
    /// 宿主上没有可用的提供方（模型目录没加载等）；线上 `desktop_unavailable`。
    pub const PROVIDER_UNAVAILABLE: &str = "MOBILE_BIZ_PROVIDER_UNAVAILABLE";
    /// 预发送队列里没有这一条（已发出、已删、宿主重启过）；线上 `not_found`。
    pub const QUEUE_NOT_FOUND: &str = "MOBILE_BIZ_QUEUE_NOT_FOUND";
    /// 手机手里的状态已过期（方案修订号被别处先改了）；线上 `rejected`。
    pub const STATE_STALE: &str = "MOBILE_BIZ_STATE_STALE";
    /// 删项目 / 转联调组前的账号作用域复核没过（维护期、账号切换中、令牌失效）；线上 `rejected`。
    pub const SCOPE_REJECTED: &str = "MOBILE_BIZ_SCOPE_REJECTED";
    /// 编辑重发时截断历史没成（写备份 / 边界 / 段失败）；线上 `rejected`。
    pub const BRANCH_FAILED: &str = "MOBILE_BIZ_BRANCH_FAILED";
}

/// 失败回执：码、说明与附加字段（如 `reason`）；`internal` 只进日志（[`internal`]）。
/// `extra` 装箱：`Ack` 的 `Err` 要小（clippy `result_large_err`），附加字段只在少数拒绝里有。
#[derive(Debug, Clone, PartialEq)]
pub(in crate::mobile::business) struct Fail {
    pub(in crate::mobile::business) code: &'static str,
    pub(in crate::mobile::business) message: String,
    pub(in crate::mobile::business) extra: Box<Value>,
    pub(in crate::mobile::business) internal: Option<&'static str>,
}

impl Fail {
    pub(in crate::mobile::business) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            extra: Box::new(Value::Null),
            internal: None,
        }
    }

    pub(super) fn with(mut self, extra: Value) -> Self {
        self.extra = Box::new(extra);
        self
    }

    /// 挂上只进日志的内部码；不进回执。
    pub(in crate::mobile::business) fn internal(mut self, code: &'static str) -> Self {
        self.internal = Some(code);
        self
    }
}

/// 宿主拒绝换成回执：没登录 / 没模型按「电脑端暂不可用」，原始码放进 `reason`。
impl From<TurnRefusal> for Fail {
    fn from(refusal: TurnRefusal) -> Self {
        let code = match refusal.kind {
            RefusalKind::BadRequest => code::BAD_REQUEST,
            RefusalKind::NotFound => code::NOT_FOUND,
            RefusalKind::Busy => code::BUSY,
            RefusalKind::NotReady => code::DESKTOP_UNAVAILABLE,
            RefusalKind::Rejected => code::REJECTED,
            RefusalKind::Internal => code::INTERNAL,
        };
        Fail::new(code, refusal.message).with(json!({ "reason": refusal.code }))
    }
}

/// 处理结果：成功时是回执里的其余字段（可为空对象）。
pub(in crate::mobile::business) type Ack = Result<Value, Fail>;

pub(in crate::mobile::business) fn fail(code: &'static str, message: impl Into<String>) -> Ack {
    Err(Fail::new(code, message))
}

pub(in crate::mobile::business) fn ok() -> Ack {
    Ok(json!({}))
}

/// 回执给发来这一帧的手机，并记一条只带帧类型与回执码的日志（bridgeAck.ts `logInbound`）；
/// 有内部码时一并记上（只进日志）。
pub(in crate::mobile::business) fn reply(device_id: &str, frame_id: &str, kind: &str, ack: Ack) {
    let (label, internal) = match &ack {
        Ok(body) if body.get("queued") == Some(&Value::Bool(true)) => ("queued", None),
        Ok(_) => ("ok", None),
        Err(fail) => (fail.code, fail.internal),
    };
    match internal {
        Some(internal) => {
            tracing::info!(
                kind,
                ack = label,
                internal,
                "mobile inbound handled on host"
            )
        }
        None => tracing::info!(kind, ack = label, "mobile inbound handled on host"),
    }
    let frame = match ack {
        Ok(body) => Frame::ack_ok(frame_id, body),
        Err(fail) => Frame::ack_err_with(frame_id, fail.code, &fail.message, &fail.extra),
    };
    SERVICE.push(Some(device_id), &frame);
}

/// 把投影算出的帧推出去；`device: None` 为广播。
pub(super) fn send(frames: Vec<Outgoing>) {
    for out in frames {
        let frame = Frame::new(&out.frame.kind, out.frame.body);
        SERVICE.push(out.device.as_deref(), &frame);
    }
}

/// 账号作用域写守卫：签发当前令牌后与图形版命令同一道核验，守卫活着时账号切换要等它。
/// 没过回 `rejected`（内部码 [`internal::SCOPE_REJECTED`]）。
pub(in crate::mobile::business) async fn write_guard(
    state: &'static AppState,
    operation: &'static str,
) -> Result<RwLockReadGuard<'static, ()>, Fail> {
    let token = state.issue_account_scope_token();
    let guard = state.account_scope_write_lock.read().await;
    require_current_scope(state, token.as_ref(), operation).map_err(|error| {
        Fail::new(code::REJECTED, error.message).internal(internal::SCOPE_REJECTED)
    })?;
    Ok(guard)
}

/// 帧体里的字符串字段；不是字符串按空串（bridgeAck.ts `str`）。
pub(in crate::mobile::business) fn str_of<'a>(body: &'a Value, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refusals_map_to_phone_codes_and_keep_the_host_code() {
        let refusal = TurnRefusal {
            kind: RefusalKind::NotReady,
            code: "NOT_READY".into(),
            message: "not logged in".into(),
        };
        let fail = Fail::from(refusal);
        assert_eq!(fail.code, code::DESKTOP_UNAVAILABLE);
        assert_eq!(fail.extra["reason"], "NOT_READY");
        let busy = TurnRefusal {
            kind: RefusalKind::Busy,
            code: "TURN_BUSY".into(),
            message: String::new(),
        };
        assert_eq!(Fail::from(busy).code, code::BUSY);
    }

    #[test]
    fn internal_codes_stay_out_of_the_wire_fields() {
        let fail = Fail::new(code::NOT_FOUND, "gone").internal(internal::QUEUE_NOT_FOUND);
        assert_eq!(fail.code, code::NOT_FOUND);
        assert_eq!(fail.internal, Some(internal::QUEUE_NOT_FOUND));
        // 回执只带 code / message / extra，内部码不进帧。
        let frame = Frame::ack_err_with("f1", fail.code, &fail.message, &fail.extra);
        let text = serde_json::to_string(&frame).expect("frame");
        assert!(!text.contains("MOBILE_BIZ_"));
        for code in [
            internal::PROVIDER_UNAVAILABLE,
            internal::QUEUE_NOT_FOUND,
            internal::STATE_STALE,
            internal::SCOPE_REJECTED,
            internal::BRANCH_FAILED,
        ] {
            assert!(code.starts_with("MOBILE_BIZ_"));
        }
    }

    #[test]
    fn str_of_treats_non_strings_as_empty() {
        let body = json!({ "a": "x", "b": 1 });
        assert_eq!(str_of(&body, "a"), "x");
        assert_eq!(str_of(&body, "b"), "");
        assert_eq!(str_of(&body, "c"), "");
    }
}
