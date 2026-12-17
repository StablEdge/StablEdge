//! `ChannelBackfillResult.truncated`（协议 backfill-result 顶层可选 boolean）的序列化往返。
//! 生成文件不可手改，测试放在这里。

use super::generated_backfill_result::{ChannelBackfillResult, ChannelBackfillStatus};
use serde_json::json;

fn old_frame() -> serde_json::Value {
    json!({
        "schema_version": 1,
        "request_id": "bf-1",
        "account_id": "cli_app",
        "peer_id": "oc-1",
        "status": "completed",
        "fetched_count": 3,
        "max_create_time_ms": 1_730_600_000_009_i64,
        "retryable": false,
        "completed_at": 1
    })
}

#[test]
fn a_frame_without_truncated_parses_as_none_and_stays_absent() {
    let parsed: ChannelBackfillResult = serde_json::from_value(old_frame()).unwrap();
    assert_eq!(parsed.truncated, None);
    assert_eq!(parsed.status, ChannelBackfillStatus::Completed);
    assert_eq!(parsed.validate(), Ok(()));
    let written = serde_json::to_value(&parsed).unwrap();
    assert!(written.get("truncated").is_none());
    assert_eq!(written, old_frame());
}

#[test]
fn truncated_true_survives_a_round_trip() {
    let mut frame = old_frame();
    frame["truncated"] = json!(true);
    let parsed: ChannelBackfillResult = serde_json::from_value(frame.clone()).unwrap();
    assert_eq!(parsed.truncated, Some(true));
    let written = serde_json::to_value(&parsed).unwrap();
    assert_eq!(written.get("truncated"), Some(&json!(true)));
    assert_eq!(written, frame);
}

#[test]
fn some_true_set_in_rust_is_written_back() {
    let mut parsed: ChannelBackfillResult = serde_json::from_value(old_frame()).unwrap();
    parsed.truncated = Some(true);
    let reparsed: ChannelBackfillResult =
        serde_json::from_value(serde_json::to_value(&parsed).unwrap()).unwrap();
    assert_eq!(reparsed.truncated, Some(true));
}

#[test]
fn a_non_boolean_truncated_is_rejected() {
    let mut frame = old_frame();
    frame["truncated"] = json!("yes");
    assert!(serde_json::from_value::<ChannelBackfillResult>(frame).is_err());
}
