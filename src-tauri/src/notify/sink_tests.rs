use std::collections::BTreeMap;

use serde_json::json;

use super::*;
use crate::notify::request::{DesktopNotifyKind, NotifyTopic};

#[test]
fn show_payload_flattens_the_bridge_fields() {
    let params = BTreeMap::from([("tool_name".to_owned(), "file_create".to_owned())]);
    let value = payload_value(&HostNotifyPayload {
        op: OP_SHOW,
        tag: Some("approval:a1"),
        show: Some(ShowFields {
            title_key: Some("kb:channel.mobile.notify.approval"),
            body_key: None,
            params: &params,
            title: "需要你确认",
            body: "整理周报",
            category: DesktopNotifyKind::ActionRequired.category(),
            topic: NotifyTopic::Action.as_str(),
            quiet: false,
            silent: false,
            count: 1,
            thread_id: Some("thread-1"),
            os_delivered: true,
        }),
    })
    .unwrap();
    assert_eq!(
        value,
        json!({
            "op": "show",
            "tag": "approval:a1",
            "title_key": "kb:channel.mobile.notify.approval",
            "body_key": null,
            "params": { "tool_name": "file_create" },
            "title": "需要你确认",
            "body": "整理周报",
            "category": "action_required",
            "topic": "action",
            "quiet": false,
            "silent": false,
            "count": 1,
            "thread_id": "thread-1",
            "os_delivered": true,
        })
    );
}

#[test]
fn show_payload_omits_thread_id_for_other_targets() {
    let params = BTreeMap::new();
    let value = payload_value(&HostNotifyPayload {
        op: OP_SHOW,
        tag: Some("todo-new"),
        show: Some(ShowFields {
            title_key: None,
            body_key: None,
            params: &params,
            title: "StablEdge",
            body: "",
            category: DesktopNotifyKind::Info.category(),
            topic: NotifyTopic::Todo.as_str(),
            quiet: true,
            silent: true,
            count: 3,
            thread_id: None,
            os_delivered: false,
        }),
    })
    .unwrap();
    assert!(value.get("thread_id").is_none());
    assert_eq!(value["count"], 3);
    assert_eq!(value["silent"], true);
}

#[test]
fn retract_payload_only_carries_the_tag() {
    let value = payload_value(&HostNotifyPayload {
        op: OP_RETRACT,
        tag: Some("question:q1"),
        show: None,
    })
    .unwrap();
    assert_eq!(value, json!({ "op": "retract", "tag": "question:q1" }));
}

#[test]
fn count_only_reports_no_system_notification() {
    // 没有宿主上下文时桥推不出去，也不能报成系统通知弹过。
    let outcome = route_count_only(&NotifyRequest::default());
    assert!(!outcome.os_delivered && !outcome.deduped);
}

#[test]
fn apns_sink_is_interface_only() {
    let request = NotifyRequest::default();
    assert!(!ApnsSink.show(&request, &NotifyOutcome::default()));
    assert!(!ApnsSink.retract("approval:a1", None));
    let names: Vec<&str> = FOLLOW_SINKS.iter().map(|sink| sink.name()).collect();
    assert_eq!(names, ["bridge", "apns"]);
}
