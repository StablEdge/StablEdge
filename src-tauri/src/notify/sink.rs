//! 通知的出口（[`NotifySink`]）：系统通知（[`OsSink`]）先投，结果交给后面的出口——
//! 终端桥（[`BridgeSink`]，系统通知没弹出来时由客户端自己响铃 / 显示横幅）、
//! 手机推送（[`ApnsSink`]，目前只有接口）。
//!
//! 一个出口失败不影响别的出口；失败只进日志（通知是 best-effort 辅助通道）。

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::Value;

use super::request::{DesktopNotifyTarget, NotifyOutcome, NotifyRequest};
use super::{HOST_NOTIFY, LOG_TARGET, OP_RETRACT, OP_SHOW};
use crate::host::events::{to_value, EmitTarget};

/// 一个通知出口。
pub(crate) trait NotifySink: Send + Sync {
    /// 日志里的名字。
    fn name(&self) -> &'static str;
    /// 投一条。`so_far` 是排在前面的出口的结果；返回这个出口有没有送达。
    fn show(&self, request: &NotifyRequest, so_far: &NotifyOutcome) -> bool;
    /// 按 tag 撤回（`target` 须与发送时一致）；返回有没有撤回一条。
    fn retract(&self, tag: &str, target: Option<&DesktopNotifyTarget>) -> bool;
}

/// 系统通知：Windows toast（终端版自己的 AUMID）、Linux D-Bus；macOS 不弹（只走终端桥）。
pub(crate) struct OsSink;

/// 宿主事件总线上的 [`HOST_NOTIFY`]（只给宿主内订阅方），终端桥转成 `notify` / `notify_retract`。
pub(crate) struct BridgeSink;

/// 手机推送的接口位。宿主侧的离线推送现在由 `mobile::push_watch` 直接订提醒事件发，
/// 这里不重复推；以后收口到这里时实现 `show` / `retract`。
pub(crate) struct ApnsSink;

/// 系统通知之后依次投的出口。
const FOLLOW_SINKS: [&dyn NotifySink; 2] = [&BridgeSink, &ApnsSink];

/// 系统通知先投，再把结果交给其余出口。
pub(crate) fn route(request: &NotifyRequest) -> NotifyOutcome {
    let os_delivered = OsSink.show(request, &NotifyOutcome::default());
    let outcome = NotifyOutcome {
        os_delivered,
        deduped: false,
    };
    for sink in FOLLOW_SINKS {
        let delivered = sink.show(request, &outcome);
        tracing::debug!(target: LOG_TARGET, sink = sink.name(), delivered, "notify sink");
    }
    outcome
}

/// 闸门判了不发、但要给终端计数（[`super::policy::Screened::CountOnly`]）：只投终端桥，
/// `os_delivered` 记为真，客户端就不会自己响铃或弹横幅；系统通知和手机推送都不投。
pub(crate) fn route_count_only(request: &NotifyRequest) -> NotifyOutcome {
    let counted = NotifyOutcome {
        os_delivered: true,
        deduped: false,
    };
    let delivered = BridgeSink.show(request, &counted);
    tracing::debug!(target: LOG_TARGET, delivered, "notify count only");
    NotifyOutcome::default()
}

/// 所有出口都撤一遍；返回系统通知有没有撤回一条。
pub(crate) fn retract_all(tag: &str, target: Option<&DesktopNotifyTarget>) -> bool {
    let removed = OsSink.retract(tag, target);
    for sink in FOLLOW_SINKS {
        let retracted = sink.retract(tag, target);
        tracing::debug!(target: LOG_TARGET, sink = sink.name(), retracted, "notify retract");
    }
    removed
}

impl NotifySink for OsSink {
    fn name(&self) -> &'static str {
        "os"
    }

    fn show(&self, request: &NotifyRequest, _so_far: &NotifyOutcome) -> bool {
        super::os::show(request)
    }

    fn retract(&self, tag: &str, target: Option<&DesktopNotifyTarget>) -> bool {
        super::os::retract(tag, target)
    }
}

/// [`HOST_NOTIFY`] 的负载。字段名即桥事件 `notify` / `notify_retract` 的字段（`op` 除外）。
#[derive(Debug, Clone, Serialize)]
pub(crate) struct HostNotifyPayload<'a> {
    pub op: &'static str,
    pub tag: Option<&'a str>,
    /// 只有 `op = show` 带，字段平铺到顶层。
    #[serde(flatten)]
    pub show: Option<ShowFields<'a>>,
}

/// `op = show` 时平铺进负载的字段。
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ShowFields<'a> {
    pub title_key: Option<&'a str>,
    pub body_key: Option<&'a str>,
    pub params: &'a BTreeMap<String, String>,
    pub title: &'a str,
    pub body: &'a str,
    pub category: &'static str,
    /// 主题（`NotifyTopic` 的线上名），客户端据此数件数。
    pub topic: &'static str,
    /// 闸门判了静默：客户端只更新状态，不响铃、不弹横幅。
    pub quiet: bool,
    /// 静音（`quiet` 或提示音关了）：客户端不响铃。
    pub silent: bool,
    /// 这一条新增的件数（至少 1，不受隐私改写影响），客户端累加到状态栏。
    pub count: u32,
    /// 目标是对话时的对话 id；不是对话时不带这个字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<&'a str>,
    pub os_delivered: bool,
}

/// 负载转成线上 JSON。
pub(crate) fn payload_value(payload: &HostNotifyPayload<'_>) -> Option<Value> {
    to_value(payload)
        .map_err(|error| tracing::warn!(target: LOG_TARGET, %error, "serialize host_notify"))
        .ok()
}

fn emit_bridge(payload: &HostNotifyPayload<'_>) -> bool {
    let Some(value) = payload_value(payload) else {
        return false;
    };
    match crate::host::context() {
        Ok(context) => match context
            .events()
            .emit(EmitTarget::Bridge, HOST_NOTIFY, value)
        {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, %error, "emit host_notify failed");
                false
            }
        },
        Err(error) => {
            tracing::debug!(target: LOG_TARGET, %error, "host context missing; host_notify dropped");
            false
        }
    }
}

impl NotifySink for BridgeSink {
    fn name(&self) -> &'static str {
        "bridge"
    }

    fn show(&self, request: &NotifyRequest, so_far: &NotifyOutcome) -> bool {
        emit_bridge(&HostNotifyPayload {
            op: OP_SHOW,
            tag: request.effective_tag(),
            show: Some(ShowFields {
                title_key: request.title_key.as_deref(),
                body_key: request.body_key.as_deref(),
                params: &request.params,
                title: &request.title,
                body: &request.body,
                category: request.kind.category(),
                topic: request.topic().as_str(),
                quiet: request.quiet,
                silent: request.silent,
                count: request.count(),
                thread_id: request.thread_id(),
                os_delivered: so_far.os_delivered,
            }),
        })
    }

    fn retract(&self, tag: &str, _target: Option<&DesktopNotifyTarget>) -> bool {
        emit_bridge(&HostNotifyPayload {
            op: OP_RETRACT,
            tag: Some(tag),
            show: None,
        })
    }
}

impl NotifySink for ApnsSink {
    fn name(&self) -> &'static str {
        "apns"
    }

    fn show(&self, _request: &NotifyRequest, _so_far: &NotifyOutcome) -> bool {
        false
    }

    fn retract(&self, _tag: &str, _target: Option<&DesktopNotifyTarget>) -> bool {
        false
    }
}

#[cfg(test)]
#[path = "sink_tests.rs"]
mod tests;
