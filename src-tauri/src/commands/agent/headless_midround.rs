//! headless / 渠道轮次的轮中送达落段：没有前端去处理 `midround_delivery_applied` 帧，
//! 由宿主把它攒进本轮的 [`TurnTranscript`]，再经 `on_progress` → `channel_threads::replace_turn`
//! 随整轮一起落库（段形状与回合切分见 `storage::channel_midround`）。
//!
//! 三个来源，按 `delivery_id` 幂等，只落一段：
//! - 流里的送达帧本身；
//! - sidecar 收尾帧（done / error）带的本条流清单（`MidRoundDeliveryLedger`），补上途中丢的帧；
//! - 断流（读流出错 / EOF 没等到收尾帧）时向 sidecar 查到的账本（`stream_midround::fetch_ledger`）。
//!
//! 补写的段落在本轮已攒内容的末尾（与桌面端 `streamMidRoundReconcile` 同一取舍）。

use serde_json::Value;

use super::generated_midround_delivery::MidRoundDelivery;
use super::headless_transcript::TurnTranscript;
use super::stream_midround::{valid_delivery, LEDGER_FIELD};
use crate::commands::storage::channel_midround::{delivery_id_of, delivery_segment};

/// 吸收一帧：送达帧落段；任何帧（实际是收尾帧）上带的清单逐条补段。
pub(super) fn absorb(transcript: &mut TurnTranscript, event: &Value) {
    absorb_one(transcript, event);
    if let Some(items) = event.get(LEDGER_FIELD).and_then(Value::as_array) {
        absorb_all(transcript, items);
    }
}

/// 吸收一份清单（收尾帧上的 / 断流后查到的）。
pub(super) fn absorb_all(transcript: &mut TurnTranscript, items: &[Value]) {
    for item in items {
        absorb_one(transcript, item);
    }
}

fn absorb_one(transcript: &mut TurnTranscript, frame: &Value) {
    let Some(delivery) =
        valid_delivery(frame).and_then(|raw| serde_json::from_value::<MidRoundDelivery>(raw).ok())
    else {
        return;
    };
    let id = delivery.delivery_id.as_str();
    if transcript
        .segments()
        .iter()
        .any(|segment| delivery_id_of(segment) == Some(id))
    {
        return;
    }
    transcript.push_segment(delivery_segment(&delivery));
}

#[cfg(test)]
#[path = "headless_midround_tests.rs"]
mod tests;
