//! 手机配对与安全档公钥登记的确认事件转给终端（`mobile` 的子模块，从 `mobile.rs` 拆出以守 300 行评估线）。
//!
//! 宿主 `server.rs` 收到手机配对请求时发 `mobile_pair_request`、了结时发 `mobile_pair_resolved`；
//! 已配对手机首次出示安全档公钥时 `thread_safety_keys.rs` 发 `mobile_safety_key_request` /
//! `mobile_safety_key_resolved`（图形版的确认框就听这四个）。桥经宿主订阅转成同名事件，只发给已认证的
//! 本机连接、总闸关着不发（[`pair_event_value`]）。落后丢了事件只记 warn：终端的确认框有过期时间，
//! 图形版那边照旧能确认。

use serde_json::Value;

use crate::ipc::constants::events as host_events;
use crate::ipc::constants::thread_events;
use crate::mobile::feature;
use crate::tui_bridge::protocol::{events, mobile_events};
use crate::tui_bridge::{broadcast, host_feed};

/// 转给终端的配对事件字段（白名单，宿主以后加的字段不自动出桥）。`address` 同图形版确认框，
/// 供用户核对是不是自己手里那台。
const PAIR_REQUEST_FIELDS: &[&str] = &[
    "request_id",
    "name",
    "model",
    "os",
    "address",
    "via",
    "expires_at",
];
const PAIR_RESOLVED_FIELDS: &[&str] = &["request_id", "outcome", "device_id"];
/// 公钥登记请求：`fingerprint` 与手机上显示的同一串，供用户核对（公钥本身不出桥）。
const SAFETY_KEY_REQUEST_FIELDS: &[&str] = &[
    "request_id",
    "device_id",
    "device_name",
    "model",
    "fingerprint",
    "expires_at",
];
const SAFETY_KEY_RESOLVED_FIELDS: &[&str] = &["request_id", "outcome"];

/// 宿主的四种确认事件：配对请求 / 了结、安全档公钥登记请求 / 了结。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PairEvent {
    Request,
    Resolved,
    SafetyKeyRequest,
    SafetyKeyResolved,
}

impl PairEvent {
    /// 起桥时逐个挂监听。
    pub(super) const ALL: [Self; 4] = [
        Self::Request,
        Self::Resolved,
        Self::SafetyKeyRequest,
        Self::SafetyKeyResolved,
    ];

    pub(super) fn host_event(self) -> &'static str {
        match self {
            Self::Request => host_events::MOBILE_PAIR_REQUEST,
            Self::Resolved => host_events::MOBILE_PAIR_RESOLVED,
            Self::SafetyKeyRequest => thread_events::MOBILE_SAFETY_KEY_REQUEST,
            Self::SafetyKeyResolved => thread_events::MOBILE_SAFETY_KEY_RESOLVED,
        }
    }

    pub(super) fn bridge_event(self) -> &'static str {
        match self {
            Self::Request => events::MOBILE_PAIR_REQUEST,
            Self::Resolved => events::MOBILE_PAIR_RESOLVED,
            Self::SafetyKeyRequest => mobile_events::MOBILE_SAFETY_KEY_REQUEST,
            Self::SafetyKeyResolved => mobile_events::MOBILE_SAFETY_KEY_RESOLVED,
        }
    }

    fn fields(self) -> &'static [&'static str] {
        match self {
            Self::Request => PAIR_REQUEST_FIELDS,
            Self::Resolved => PAIR_RESOLVED_FIELDS,
            Self::SafetyKeyRequest => SAFETY_KEY_REQUEST_FIELDS,
            Self::SafetyKeyResolved => SAFETY_KEY_RESOLVED_FIELDS,
        }
    }
}

/// 宿主配对事件的原始载荷 → 转给终端的 `data`（单测从原始文本测起；生产走 [`pair_event_value`]）。
#[cfg(test)]
pub(super) fn pair_event(beta_enabled: bool, raw: &str, kind: PairEvent) -> Option<Value> {
    if !beta_enabled {
        return None;
    }
    let payload: Value = serde_json::from_str(raw).ok()?;
    pair_event_value(beta_enabled, &payload, kind)
}

/// 宿主配对事件的载荷 → 转给终端的 `data`。总闸关着、载荷不是对象都不转（`None`）。
pub(super) fn pair_event_value(
    beta_enabled: bool,
    payload: &Value,
    kind: PairEvent,
) -> Option<Value> {
    if !beta_enabled {
        return None;
    }
    let source = payload.as_object()?;
    let data: serde_json::Map<String, Value> = kind
        .fields()
        .iter()
        .filter_map(|key| source.get(*key).map(|v| ((*key).to_owned(), v.clone())))
        .collect();
    Some(Value::Object(data))
}

/// 订阅一个宿主确认事件，有终端连着就转成同名桥事件（总闸每次现读）。
pub(super) fn forward_pair_event(kind: PairEvent) {
    host_feed::forward(
        kind.host_event(),
        move |payload| {
            if !broadcast::has_subscribers() {
                return;
            }
            if let Some(data) = pair_event_value(feature::beta_enabled(), &payload, kind) {
                broadcast::publish(kind.bridge_event(), data);
            }
        },
        |_| {},
    );
}
