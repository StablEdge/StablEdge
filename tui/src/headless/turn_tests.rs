use serde_json::json;

use super::*;

fn run(frames: &[serde_json::Value]) -> (TurnResult, Vec<Update>) {
    let mut result = TurnResult::default();
    let updates = frames
        .iter()
        .flat_map(|frame| result.apply(frame))
        .collect();
    (result, updates)
}

#[test]
fn tokens_concatenate_and_retract_drops_that_iteration() {
    let (mut result, updates) = run(&[
        json!({"type": "token", "content": "Hel", "model_iteration_id": "a"}),
        json!({"type": "token", "content": "lo", "model_iteration_id": "a"}),
        json!({"type": "token", "content": "draft", "model_iteration_id": "b"}),
        json!({"type": "token_retract", "model_iteration_id": "b"}),
        json!({"type": "token", "content": "!", "model_iteration_id": "c"}),
    ]);
    assert_eq!(result.text(), "Hello!");
    assert!(updates.contains(&Update::Retract));
    result.finish(&json!({"stream_id": "s", "error": null, "changed": []}));
    assert_eq!(result.outcome, Some(Outcome::Completed));
    assert!(!result.changed);
}

#[test]
fn retract_without_iteration_drops_the_latest_one() {
    let (result, _) = run(&[
        json!({"type": "token", "content": "keep", "model_iteration_id": "a"}),
        json!({"type": "token", "content": "drop", "model_iteration_id": "b"}),
        json!({"type": "token_retract"}),
    ]);
    assert_eq!(result.text(), "keep");
}

#[test]
fn retract_of_unknown_iteration_emits_nothing() {
    let (_, updates) = run(&[
        json!({"type": "token", "content": "x", "model_iteration_id": "a"}),
        json!({"type": "token_retract", "model_iteration_id": "zzz"}),
    ]);
    assert!(!updates.contains(&Update::Retract));
}

#[test]
fn tools_pair_by_call_id_and_blocked_calls_are_denied() {
    let (result, updates) = run(&[
        json!({"type": "tool_start", "tool": "read_file", "call_id": "c1", "input": {"path": "a"}}),
        json!({"type": "tool_result", "tool": "read_file", "call_id": "c1", "output": "ok"}),
        json!({"type": "tool_result", "tool": "shell", "call_id": "c2", "output": "blocked",
               "executed": false, "reason_code": "UNATTENDED_DENIED"}),
    ]);
    assert_eq!(result.tools.len(), 2);
    assert!(result.tools[0].ok);
    assert_eq!(result.tools[0].output, Some(json!("ok")));
    assert!(!result.tools[1].ok);
    assert_eq!(
        result.denied,
        vec![Denied {
            tool: "shell".into(),
            reason_code: "UNATTENDED_DENIED".into(),
            message: "blocked".into(),
        }]
    );
    assert!(matches!(updates.last(), Some(Update::Denied(_))));
}

#[test]
fn todos_replace_merge_and_change_status() {
    let (result, _) = run(&[
        json!({"type": "todo_update", "todos": [
            {"id": "1", "content": "a", "status": "pending"},
            {"id": "2", "content": "b", "status": "pending"}]}),
        json!({"type": "todo_delta", "todo": {"id": "2", "content": "b2", "status": "in_progress"}}),
        json!({"type": "todo_delta", "todo": {"id": "3", "content": "c", "status": "pending"}}),
        json!({"type": "todo_status", "todo_id": "1", "status": "completed"}),
        json!({"type": "todo_status", "index": 2, "status": "completed"}),
        json!({"type": "todo_status", "index": 9, "status": "completed"}),
    ]);
    let summary: Vec<(&str, &str)> = result
        .todos
        .iter()
        .map(|todo| (todo.content.as_str(), todo.status.as_str()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("a", "completed"),
            ("b2", "in_progress"),
            ("c", "completed")
        ]
    );
}

#[test]
fn plan_done_sets_todos_from_the_plan() {
    let (result, _) = run(&[json!({"type": "plan_done", "plan": {
        "todos": [{"id": "p1", "content": "step", "status": "pending"}]}})]);
    assert_eq!(result.todos.len(), 1);
    assert_eq!(result.todos[0].id.as_deref(), Some("p1"));
}

#[test]
fn cards_pass_through_to_the_frontend() {
    let card = json!({"type": "tool_permission_request", "approval_id": "a1"});
    let (_, updates) = run(std::slice::from_ref(&card));
    assert_eq!(updates, vec![Update::Permission(card)]);
}

#[test]
fn outcome_prefers_turn_end_fields() {
    let mut result = TurnResult::default();
    result.apply(&json!({"type": "done", "reason": "aborted"}));
    result.finish(&json!({"outcome": "failed", "code": "QUOTA_EXHAUSTED", "error": "no quota"}));
    assert_eq!(result.outcome, Some(Outcome::Failed));
    assert_eq!(result.code.as_deref(), Some("QUOTA_EXHAUSTED"));
    assert_eq!(result.message.as_deref(), Some("no quota"));
}

#[test]
fn image_rejection_hint_survives_turn_end() {
    let mut result = TurnResult::default();
    let code = "IMAGE_REQUEST_REJECTED";
    result.apply(&json!({"type": "error", "message": "rejected", "code": code}));
    result.finish(&json!({"error": "backend error", "outcome": "failed", "code": code}));
    assert_eq!(result.outcome, Some(Outcome::Failed));
    assert_eq!(result.code.as_deref(), Some(code));
    assert_eq!(
        result.message,
        Some(crate::i18n::t("chat:errors.codes.imageRequestRejected"))
    );
    assert!(result.message.unwrap().contains("400"));
}

#[test]
fn old_host_outcome_is_inferred() {
    let mut aborted = TurnResult::default();
    aborted.apply(&json!({"type": "done", "reason": "aborted"}));
    aborted.finish(&json!({"error": null, "changed": []}));
    assert_eq!(aborted.outcome, Some(Outcome::Aborted));

    let mut failed = TurnResult::default();
    failed.apply(&json!({"type": "error", "message": "denied", "code": "REAL_NAME_REQUIRED"}));
    failed.finish(&json!({"error": "REAL_NAME_REQUIRED: denied", "changed": [{"path": "a"}]}));
    assert_eq!(failed.outcome, Some(Outcome::Failed));
    assert_eq!(failed.code.as_deref(), Some("REAL_NAME_REQUIRED"));
    assert!(failed.changed);

    let mut done = TurnResult::default();
    done.finish(&json!({}));
    assert_eq!(done.outcome, Some(Outcome::Completed));
}

/// 桥 1.9.0：宿主给了不认识的 `outcome` 按失败，不再自己推。
#[test]
fn unknown_outcome_counts_as_failed() {
    let mut result = TurnResult::default();
    result.finish(&json!({"outcome": "paused", "error": null}));
    assert_eq!(result.outcome, Some(Outcome::Failed));
}

#[test]
fn unknown_frames_are_ignored() {
    let (result, updates) = run(&[json!({"type": "worker_spawned"}), json!({"no_type": 1})]);
    assert!(updates.is_empty());
    assert_eq!(result.text(), "");
}

#[test]
fn output_text_keeps_strings_and_serializes_the_rest() {
    assert_eq!(output_text(&json!("a")), "a");
    assert_eq!(output_text(&serde_json::Value::Null), "");
    assert_eq!(output_text(&json!({"k": 1})), r#"{"k":1}"#);
}
