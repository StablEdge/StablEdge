//! 方案段落盘形状与跨轮改写的对照测试（期望值照前端 `planToHistoryText` /
//! `markPlanSuperseded` / `settlePlanExecution` 的行为手写）。

use serde_json::{json, Value};

use super::*;

fn plan(id: &str, state: &str) -> Value {
    json!({
        "plan_id": id,
        "title": "T",
        "summary": "S",
        "status": state,
        "steps": [{"title": "a"}],
    })
}

fn plan_segment(turn: &str, plan: Value) -> Value {
    json!({
        "id": format!("seg-{turn}"),
        "turnId": turn,
        "role": "assistant",
        "segType": SEG_PLAN,
        "content": history_text(&plan),
        "metadata": { META_PLAN: plan },
    })
}

fn supersede(id: &str) -> PlanMark {
    PlanMark {
        plan_id: id.to_owned(),
        to: status::SUPERSEDED,
        from: &[],
    }
}

fn hand_off(id: &str) -> PlanMark {
    PlanMark {
        plan_id: id.to_owned(),
        to: status::HANDED_OFF,
        from: &[status::AWAITING_CONFIRMATION, status::EXECUTING],
    }
}

#[test]
fn history_text_matches_frontend_layout() {
    let full = json!({
        "title": "Ship",
        "summary": "Do it",
        "todos": [{"content": "one", "status": "pending"}, {"content": "two", "status": "completed"}],
        "assumptions": ["A1"],
        "open_questions": ["Q1", "Q2"],
    });
    let expected = [
        "# Ship",
        "",
        "Do it",
        "",
        "## Todo",
        "- [pending] one",
        "- [completed] two",
        "",
        HEADING_ASSUMPTIONS,
        "- A1",
        "",
        HEADING_QUESTIONS,
        "- Q1",
        "- Q2",
    ]
    .join("\n");
    assert_eq!(history_text(&full), expected);
}

#[test]
fn history_text_skips_empty_sections_and_trims() {
    let bare = json!({"title": "Only", "summary": "", "todos": [], "assumptions": []});
    assert_eq!(history_text(&bare), "# Only");
}

#[test]
fn status_defaults_to_awaiting() {
    assert_eq!(status_of(&json!({})), status::AWAITING_CONFIRMATION);
    assert_eq!(status_of(&plan("p", status::EXECUTING)), status::EXECUTING);
}

#[test]
fn supersedes_ignores_self_and_empty() {
    assert_eq!(
        supersedes_of(&json!({"plan_id": "b", "supersedes": "a"})),
        Some("a")
    );
    assert_eq!(
        supersedes_of(&json!({"plan_id": "a", "supersedes": "a"})),
        None
    );
    assert_eq!(supersedes_of(&json!({"plan_id": "a"})), None);
}

#[test]
fn supersede_marks_any_other_status() {
    let segments = vec![
        plan_segment("t1", plan("a", status::AWAITING_CONFIRMATION)),
        plan_segment("t2", plan("a", status::EXECUTING)),
        plan_segment("t3", plan("a", status::SUPERSEDED)),
        plan_segment("t4", plan("b", status::AWAITING_CONFIRMATION)),
    ];
    let changed = marked_segments(&segments, "t9", &[supersede("a")]);
    let indexes: Vec<usize> = changed.iter().map(|(index, _)| *index).collect();
    assert_eq!(indexes, vec![0, 1]);
    for (index, segment) in &changed {
        let next = &segment["metadata"][META_PLAN];
        assert_eq!(status_of(next), status::SUPERSEDED);
        assert_eq!(segment["content"], Value::from(history_text(next)));
        assert_eq!(segment["id"], segments[*index]["id"]);
        assert_eq!(segment["turnId"], segments[*index]["turnId"]);
    }
}

#[test]
fn hand_off_only_from_awaiting_or_executing_and_skips_harness() {
    let mut harness = plan("a", status::EXECUTING);
    harness["harnessResume"] = json!({"checkpoint": 1});
    let segments = vec![
        plan_segment("t1", plan("a", status::AWAITING_CONFIRMATION)),
        plan_segment("t2", plan("a", status::SUPERSEDED)),
        plan_segment("t3", harness),
        plan_segment("t4", plan("a", status::HANDED_OFF)),
    ];
    let changed = marked_segments(&segments, "t9", &[hand_off("a")]);
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].0, 0);
    assert_eq!(
        status_of(&changed[0].1["metadata"][META_PLAN]),
        status::HANDED_OFF
    );
}

#[test]
fn current_turn_and_its_derived_rounds_are_left_alone() {
    let segments = vec![
        plan_segment("t9", plan("a", status::AWAITING_CONFIRMATION)),
        plan_segment("t9-steer-1", plan("a", status::AWAITING_CONFIRMATION)),
        plan_segment("t1", plan("a", status::AWAITING_CONFIRMATION)),
    ];
    let changed = marked_segments(&segments, "t9", &[supersede("a")]);
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].0, 2);
}

#[test]
fn non_plan_segments_and_malformed_metadata_are_ignored() {
    let segments = vec![
        json!({"turnId": "t1", "segType": "text", "content": "x", "metadata": {"plan": plan("a", "")}}),
        json!({"turnId": "t1", "segType": SEG_PLAN, "content": "x", "metadata": {"plan": "a"}}),
        json!({"turnId": "t1", "segType": SEG_PLAN, "content": "x"}),
    ];
    assert!(marked_segments(&segments, "t9", &[supersede("a")]).is_empty());
}
