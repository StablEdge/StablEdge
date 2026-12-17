//! 轮中送达帧（`midround_delivery_applied`）与段标记的跨端契约：sidecar 外发的帧原样
//! 反序列化进协议生成的类型并通过校验。宿主转发时按这套类型记账补写（`stream_midround`），
//! headless / 渠道轮按它落段（`headless_midround`），这里锁住线上形状。

use serde_json::json;

use super::generated_midround_delivery::{
    MidRoundDelivery, MidRoundDeliveryEvent, MidRoundDeliveryMarker, MidRoundDeliveryOrigin,
    SCHEMA_VERSION,
};

const DELIVERY_ID: &str = "0f3c9a6e2b1d4c7a9e8f001122334455";
const CONTENT: &str = "[Background subagent results] Below are the conclusions of subagents you sent to the background (delivered by the system, not a new user message):\n\n### researcher \"查价\" · failed · took 0:05\nworker_id: w2\n\n接口超时";
const MODEL_CONTENT: &str = "<definition-foot>subagent_results</definition-foot>";

fn sample_frame() -> serde_json::Value {
    json!({
        "type": "midround_delivery_applied",
        "schema_version": SCHEMA_VERSION,
        "delivery_id": DELIVERY_ID,
        "system_origin": "subagent_results",
        "content": CONTENT,
        "model_content": MODEL_CONTENT,
        "worker_ids": ["w2"],
    })
}

#[test]
fn sidecar_frame_deserializes_and_validates() {
    let frame: MidRoundDelivery = serde_json::from_value(sample_frame()).expect("frame shape");
    assert_eq!(frame.validate(), Ok(()));
    assert_eq!(frame.r#type, MidRoundDeliveryEvent::MidroundDeliveryApplied);
    assert_eq!(frame.system_origin, MidRoundDeliveryOrigin::SubagentResults);
    assert_eq!(frame.worker_ids, vec!["w2".to_string()]);
    assert_eq!(
        serde_json::to_value(&frame).expect("serialize"),
        sample_frame()
    );
}

#[test]
fn frame_with_blank_delivery_id_is_rejected() {
    let mut raw = sample_frame();
    raw["delivery_id"] = json!("  ");
    let frame: MidRoundDelivery = serde_json::from_value(raw).expect("frame shape");
    assert_eq!(frame.validate(), Err("delivery_id"));
}

#[test]
fn frame_with_unknown_version_or_origin_is_rejected() {
    let mut raw = sample_frame();
    raw["schema_version"] = json!(SCHEMA_VERSION + 1);
    let frame: MidRoundDelivery = serde_json::from_value(raw).expect("frame shape");
    assert_eq!(frame.validate(), Err("schema_version"));

    let mut raw = sample_frame();
    raw["system_origin"] = json!("not_a_known_origin");
    assert!(serde_json::from_value::<MidRoundDelivery>(raw).is_err());
}

#[test]
fn peer_message_is_an_accepted_origin() {
    // 跨对话插话（`delivery="steer"`）的送达帧用这个来源。
    let mut raw = sample_frame();
    raw["system_origin"] = json!("peer_message");
    let frame: MidRoundDelivery = serde_json::from_value(raw).expect("peer origin");
    assert_eq!(frame.system_origin, MidRoundDeliveryOrigin::PeerMessage);
    assert_eq!(frame.validate(), Ok(()));
}

#[test]
fn forwarded_frame_needs_host_fields_stripped_before_parsing() {
    // 宿主转发时给每帧注入 stream_id / stream_thread_id；协议类型拒收未知字段。
    let mut raw = sample_frame();
    raw["stream_id"] = json!("stream-1");
    assert!(serde_json::from_value::<MidRoundDelivery>(raw).is_err());
}

#[test]
fn segment_marker_deserializes_and_validates() {
    let marker: MidRoundDeliveryMarker =
        serde_json::from_value(json!({ "delivery_id": DELIVERY_ID, "worker_ids": ["w1", "w2"] }))
            .expect("marker shape");
    assert_eq!(marker.validate(), Ok(()));

    let blank: MidRoundDeliveryMarker =
        serde_json::from_value(json!({ "delivery_id": "", "worker_ids": [] }))
            .expect("marker shape");
    assert_eq!(blank.validate(), Err("delivery_id"));
}
