use super::*;

#[test]
fn thread_ids_reject_path_tricks() {
    assert_eq!(validate_thread_id(" thread-abc ").unwrap(), "thread-abc");
    assert!(validate_thread_id("../x").is_err());
    assert!(validate_thread_id("a/b").is_err());
    assert!(validate_thread_id("").is_err());
    assert!(validate_thread_id(&"a".repeat(MAX_THREAD_ID_LEN + 1)).is_err());
}

#[test]
fn new_thread_ids_match_desktop_shape() {
    let id = new_thread_id();
    let hex = id.strip_prefix(THREAD_ID_PREFIX).unwrap();
    assert_eq!(hex.len(), 32);
    assert!(hex.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(validate_thread_id(&id).is_ok());
}

#[test]
fn slim_segment_keeps_display_fields_and_clips_content() {
    let long = "字".repeat(MAX_SEGMENT_CHARS + 10);
    let segment = json!({
        "role": "assistant", "segType": "tool_result", "turnId": "t1",
        "toolName": "file_read", "content": long, "threadId": "x"
    });
    let slim = slim_segment(&segment);
    assert_eq!(slim["seg_type"], "tool_result");
    assert_eq!(slim["tool_name"], "file_read");
    assert_eq!(slim["truncated"], true);
    assert_eq!(
        slim["content"].as_str().unwrap().chars().count(),
        MAX_SEGMENT_CHARS
    );
    assert!(slim.get("threadId").is_none());
    assert!(slim.get("plan").is_none());
}

#[test]
fn slim_plan_segment_carries_plan_object() {
    let plan = json!({"plan_id": "p1", "title": "T", "status": "awaiting_confirmation"});
    let segment = json!({
        "role": "assistant", "segType": "plan", "turnId": "t1",
        "content": "# T", "metadata": {"plan": plan.clone()}
    });
    assert_eq!(slim_segment(&segment)["plan"], plan);
    let other = json!({"segType": "text", "content": "", "metadata": {"plan": plan}});
    assert!(slim_segment(&other).get("plan").is_none());
}

#[test]
fn slim_worker_group_segment_carries_members() {
    let group =
        json!({"workers": [{"id": "w1", "title": "研究员", "status": "done"}], "allDone": true});
    let segment = json!({
        "role": "assistant", "segType": "worker_group", "turnId": "t1", "content": "",
        "metadata": {"workerGroup": group.clone(), "agentName": "负责人"}
    });
    let slim = slim_segment(&segment);
    assert_eq!(slim[SLIM_WORKER_GROUP], group);
    assert_eq!(slim[SLIM_AGENT_NAME], "负责人");
    let other = json!({"segType": "text", "content": "", "metadata": {"workerGroup": group}});
    assert!(slim_segment(&other).get(SLIM_WORKER_GROUP).is_none());
}

#[test]
fn limit_param_falls_back_on_zero_or_missing() {
    assert_eq!(limit_param(&json!({"limit": 5}), 9), 5);
    assert_eq!(limit_param(&json!({"limit": 0}), 9), 9);
    assert_eq!(limit_param(&json!({}), 9), 9);
}
