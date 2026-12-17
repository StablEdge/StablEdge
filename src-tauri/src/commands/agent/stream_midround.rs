//! 轮中送达的补写通道（宿主一侧）：`midround_delivery_applied` 帧丢在宿主→前端途中、
//! 或流断在 sidecar 收尾帧之前时，前端仍能按 `delivery_id` 补写落段。
//!
//! - 透传时记下已转发的送达帧（通过协议类型 `MidRoundDelivery` 校验才记）；
//! - sidecar 的 done / error 帧本身带本条流的清单（`MidRoundDeliveryLedger.midround_deliveries`，
//!   见 `python/app/agent/midround_ledger.py`），转发前再并入宿主观察到的几条；
//! - 宿主自合成收尾帧（用户停止、读流出错 / EOF 没等到收尾帧）时，先向 sidecar
//!   `POST /api/v1/agent/midround-deliveries` 查本条流的账本；查不到（sidecar 已退出）就只用观察到的。
//!
//! 清单按 `delivery_id` 去重；前端（`streamMidRoundReconcile`）只补还没有段的那几条，
//! 所以清单重复带同一条、补写与正常帧同时到达都只落一段。宿主不落库：段由前端持有并整轮保存。
//! headless / 渠道轮没有前端，由 `headless_midround` 把同一份帧与清单攒进 `TurnTranscript`。
//!
//! 跨对话插话（`system_origin=peer_message`）的 `delivery_id` 是宿主的认领 id：转发这一帧、或收尾帧
//! 清单里带着它时，按认领 id 结算为已送达（`crate::peer::steer::mark_applied`，幂等）。

use serde_json::Value;

use crate::ipc::constants::events;
use crate::state::AppState;

use super::constants::{defaults, sidecar_routes, sse};
use super::generated_midround_delivery::{MidRoundDelivery, MidRoundDeliveryLedger};
use super::stream_frames::{abort_done_event, prepare_forward_event, stream_error_event};
use super::workers::post_sidecar;

/// 收尾帧 / 查询结果里清单的字段名（协议 `MidRoundDeliveryLedger`，锁值见测试）。
pub(super) const LEDGER_FIELD: &str = "midround_deliveries";
/// 轮中送达帧的 `type`（协议 `MidRoundDeliveryEvent`，锁值见测试）。
pub(super) const DELIVERY_FRAME_TYPE: &str = "midround_delivery_applied";
const DELIVERY_ID_FIELD: &str = "delivery_id";
const ORIGIN_FIELD: &str = "system_origin";
/// 跨对话插话的送达来源（协议 `MidRoundDeliveryOrigin::PeerMessage`，锁值见测试）。
pub(super) const ORIGIN_PEER_MESSAGE: &str = "peer_message";
const OP: &str = "agent_midround_deliveries";

/// 一条流里宿主转发过的轮中送达。
#[derive(Debug, Default)]
pub(super) struct MidRoundLedger {
    stream_id: String,
    thread_id: String,
    observed: Vec<Value>,
}

impl MidRoundLedger {
    pub(super) fn new(stream_id: &str, thread_id: &str) -> Self {
        Self {
            stream_id: stream_id.to_string(),
            thread_id: thread_id.to_string(),
            observed: Vec::new(),
        }
    }

    /// 转发一帧 sidecar 帧：送达帧先记下，终止帧并入观察到的清单。返回 `(帧, 是否终止帧)`。
    pub(super) fn forward(&mut self, event: Value) -> (Value, bool) {
        if let Some(delivery) = valid_delivery(&event) {
            push_unique(&mut self.observed, delivery);
        }
        let (mut event, terminal) = prepare_forward_event(event, &self.stream_id, &self.thread_id);
        if terminal {
            merge_into(&mut event, &self.observed);
        }
        settle_peer_steers(&event);
        (event, terminal)
    }

    /// 用户停止：合成 aborted done，附上账本后发给前端。
    pub(super) async fn emit_abort_done(&self, state: &AppState) {
        let event = abort_done_event(&self.stream_id, &self.thread_id);
        self.emit_with_ledger(state, event).await;
    }

    /// 断流（读流出错 / EOF 没有收尾帧）：合成可重试错误帧，附上账本后发给前端。
    pub(super) async fn emit_stream_error(&self, state: &AppState, message: &str) {
        let event = stream_error_event(&self.stream_id, &self.thread_id, message);
        self.emit_with_ledger(state, event).await;
    }

    async fn emit_with_ledger(&self, state: &AppState, mut event: Value) {
        let fetched = fetch_ledger(state, &self.thread_id, &self.stream_id).await;
        merge_into(&mut event, &fetched);
        merge_into(&mut event, &self.observed);
        settle_peer_steers(&event);
        let _ = crate::host::emit(events::AGENT_STREAM, &event);
    }
}

/// 向 sidecar 查一条流的送达账本（已校验）；查不到（sidecar 已退出 / 超时）时为空。
/// 桌面流合成收尾帧、headless 轮断流时共用（`headless::collect_reply` 的 `recover`）。
pub(super) async fn fetch_ledger(state: &AppState, thread_id: &str, stream_id: &str) -> Vec<Value> {
    let body = serde_json::json!({ "thread_id": thread_id, "stream_id": stream_id });
    match post_sidecar(
        state,
        OP,
        sidecar_routes::AGENT_MIDROUND_DELIVERIES,
        defaults::MIDROUND_LEDGER_HTTP_TIMEOUT_SECS,
        body,
    )
    .await
    {
        Ok(data) => parse_ledger(data),
        Err(error) => {
            tracing::warn!(
                target: "stabledge::agent_stream",
                op = OP,
                "midround ledger query failed, using observed frames only: {error}"
            );
            Vec::new()
        }
    }
}

/// sidecar 帧是一条合法的轮中送达时返回它（去掉宿主注入的身份字段）。
pub(super) fn valid_delivery(event: &Value) -> Option<Value> {
    if event.get(sse::TYPE_FIELD).and_then(Value::as_str) != Some(DELIVERY_FRAME_TYPE) {
        return None;
    }
    let mut raw = event.clone();
    if let Some(obj) = raw.as_object_mut() {
        obj.remove(sse::STREAM_ID_FIELD);
        obj.remove(sse::STREAM_THREAD_ID_FIELD);
    }
    let delivery: MidRoundDelivery = serde_json::from_value(raw.clone()).ok()?;
    delivery.validate().ok()?;
    Some(raw)
}

/// 查询结果（`MidRoundDeliveryLedger`）→ 合法送达清单；形状不对时为空。
pub(super) fn parse_ledger(data: Value) -> Vec<Value> {
    serde_json::from_value::<MidRoundDeliveryLedger>(data)
        .map(|ledger| {
            ledger
                .midround_deliveries
                .iter()
                .filter_map(valid_delivery)
                .collect()
        })
        .unwrap_or_default()
}

/// 把 `items` 按 `delivery_id` 去重并入帧上已有的清单；并完仍为空就不加字段。
pub(super) fn merge_into(event: &mut Value, items: &[Value]) {
    let Some(obj) = event.as_object_mut() else {
        return;
    };
    let mut merged = obj
        .get(LEDGER_FIELD)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in items {
        push_unique(&mut merged, item.clone());
    }
    if !merged.is_empty() {
        obj.insert(LEDGER_FIELD.to_string(), Value::Array(merged));
    }
}

/// 一帧里带着的跨对话插话认领 id：送达帧本身，加上收尾帧清单里的。
/// 未登记的 id（不是本进程发起的插话）结算时是空操作。
pub(super) fn peer_steer_ids(event: &Value) -> Vec<String> {
    let mut items: Vec<&Value> = Vec::new();
    if event.get(sse::TYPE_FIELD).and_then(Value::as_str) == Some(DELIVERY_FRAME_TYPE) {
        items.push(event);
    }
    if let Some(ledger) = event.get(LEDGER_FIELD).and_then(Value::as_array) {
        items.extend(ledger);
    }
    items
        .into_iter()
        .filter(|item| item.get(ORIGIN_FIELD).and_then(Value::as_str) == Some(ORIGIN_PEER_MESSAGE))
        .filter_map(|item| delivery_id(item).map(str::to_owned))
        .collect()
}

fn settle_peer_steers(event: &Value) {
    for claim_id in peer_steer_ids(event) {
        crate::peer::steer::mark_applied(&claim_id);
    }
}

fn delivery_id(item: &Value) -> Option<&str> {
    item.get(DELIVERY_ID_FIELD).and_then(Value::as_str)
}

fn push_unique(list: &mut Vec<Value>, item: Value) {
    let id = delivery_id(&item);
    if id.is_none() || list.iter().any(|existing| delivery_id(existing) == id) {
        return;
    }
    list.push(item);
}

#[cfg(test)]
#[path = "stream_midround_tests.rs"]
mod tests;
