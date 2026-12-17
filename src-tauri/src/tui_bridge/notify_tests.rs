use serde_json::json;

use super::*;

#[test]
fn show_and_retract_map_to_bridge_events_without_op() {
    let mut show = json!({ OP_FIELD: OP_SHOW, "tag": "approval:a1", "os_delivered": false });
    assert_eq!(bridge_event(&mut show), Some(events::NOTIFY));
    assert_eq!(show, json!({ "tag": "approval:a1", "os_delivered": false }));
    let mut retract = json!({ OP_FIELD: OP_RETRACT, "tag": "approval:a1" });
    assert_eq!(bridge_event(&mut retract), Some(events::NOTIFY_RETRACT));
    assert_eq!(retract, json!({ "tag": "approval:a1" }));
}

#[test]
fn unknown_or_missing_op_is_not_forwarded() {
    assert_eq!(bridge_event(&mut json!({ OP_FIELD: "other" })), None);
    assert_eq!(bridge_event(&mut json!({ "tag": "t" })), None);
    assert_eq!(bridge_event(&mut json!("not an object")), None);
}
