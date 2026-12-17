use serde_json::json;

use super::*;

fn snapshot() -> Value {
    json!({
        "schema_version": 2,
        "thread_id": "thread-a",
        "plan_id": "plan-1",
        "revision": 3,
        "lifecycle": "active",
        "resumable": true,
        "current_todo_index": 1,
        "current_todo_id": "t2",
        "current_todo_status": "in_progress",
        "current_execution_todos": [
            {"id": "s1", "content": "读配置", "activeForm": "正在读配置", "status": "completed"},
            {"id": "s2", "content": "改代码", "activeForm": "正在改代码", "status": "in_progress"}
        ],
        "updated_at": 1700
    })
}

fn plan_segment(plan_id: &str, resume: Value) -> Value {
    json!({
        "segType": "plan",
        "metadata": {"plan": {
            "plan_id": plan_id,
            "title": "重构登录",
            "todos": [
                {"id": "t1", "content": "梳理", "status": "completed"},
                {"id": "t2", "content": "实现", "status": "in_progress"},
                {"id": "t3", "content": "验收", "status": "pending"}
            ],
            "harnessResume": resume
        }}
    })
}

#[test]
fn classify_maps_status_and_envelope() {
    assert_eq!(classify(409, "{}"), SidecarReply::Stale);
    assert_eq!(classify(404, ""), SidecarReply::NotFound);
    assert_eq!(classify(500, "{}"), SidecarReply::Failed(500));
    assert_eq!(classify(200, "not json"), SidecarReply::Failed(200));
    assert_eq!(
        classify(200, r#"{"success": false}"#),
        SidecarReply::Failed(200)
    );
    assert_eq!(
        classify(200, r#"{"success": true, "data": null}"#),
        SidecarReply::Data(Value::Null)
    );
    assert_eq!(
        classify(200, r#"{"success": true, "data": {"plan_id": "p"}}"#),
        SidecarReply::Data(json!({"plan_id": "p"}))
    );
}

#[test]
fn stored_plan_takes_the_last_matching_plan_segment() {
    let older = plan_segment("plan-1", json!({"interrupted": true}));
    let other = plan_segment("plan-2", json!({}));
    let mut newer = plan_segment("plan-1", json!({"interrupted": true}));
    newer["metadata"]["plan"]["title"] = json!("新版");
    let segments = vec![older, json!({"segType": "user"}), newer, other];
    let found = stored_plan(&segments, "plan-1").unwrap();
    assert_eq!(found["title"], "新版");
    assert!(stored_plan(&segments, "plan-9").is_none());
    assert!(stored_plan(&segments, "").is_none());
}

#[test]
fn project_joins_snapshot_with_stored_steps() {
    let segment = plan_segment("plan-1", json!({"interrupted": true, "stopKind": "paused"}));
    let stored = segment["metadata"].get("plan");
    let shaped = project(&snapshot(), stored).unwrap();
    assert_eq!(shaped["harness_id"], "plan-1");
    assert_eq!(shaped["revision"], 3);
    assert_eq!(shaped["lifecycle"], "active");
    assert_eq!(shaped["resumable"], true);
    assert_eq!(shaped["interrupted"], false);
    assert_eq!(shaped["title"], "重构登录");
    assert_eq!(shaped["current_step_index"], 1);
    assert_eq!(shaped["current_step_id"], "t2");
    assert_eq!(shaped["steps"].as_array().unwrap().len(), 3);
    assert_eq!(shaped["steps"][1]["content"], "实现");
    assert_eq!(shaped["sub_steps"][1]["active_form"], "正在改代码");
    assert_eq!(shaped["updated_at"], 1700);
}

#[test]
fn project_without_stored_plan_still_has_identity() {
    let shaped = project(&snapshot(), None).unwrap();
    assert_eq!(shaped["harness_id"], "plan-1");
    assert_eq!(shaped["title"], "");
    assert_eq!(shaped["steps"], json!([]));
    assert_eq!(shaped["interrupted"], false);
}

#[test]
fn project_rejects_snapshots_without_identity() {
    assert!(project(&Value::Null, None).is_none());
    assert!(project(&json!({"plan_id": "", "revision": 1}), None).is_none());
    assert!(project(&json!({"plan_id": "p"}), None).is_none());
}

#[test]
fn interrupted_follows_merge_stop_kind() {
    let cases = [
        (json!({"interrupted": false}), true),
        (
            json!({"interrupted": true, "stopKind": "interrupted"}),
            true,
        ),
        (json!({"interrupted": true, "stopKind": "paused"}), false),
        (json!({"interrupted": true}), false),
    ];
    for (resume, expected) in cases {
        let segment = plan_segment("plan-1", resume.clone());
        let shaped = project(&snapshot(), segment["metadata"].get("plan")).unwrap();
        assert_eq!(shaped["interrupted"], expected, "{resume}");
    }
}

#[test]
fn abandoned_snapshot_is_not_resumable() {
    let mut abandoned = snapshot();
    abandoned["lifecycle"] = json!("abandoned");
    abandoned["resumable"] = json!(false);
    let shaped = project(&abandoned, None).unwrap();
    assert_eq!(shaped["lifecycle"], "abandoned");
    assert_eq!(shaped["resumable"], false);
}

#[test]
fn abandon_body_uses_sidecar_field_names() {
    let body: Value = serde_json::from_str(&abandon_body("thread-a", "plan-1", 4)).unwrap();
    assert_eq!(
        body,
        json!({"thread_id": "thread-a", "plan_id": "plan-1", "revision": 4})
    );
}
