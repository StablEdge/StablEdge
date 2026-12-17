//! 方案卡状态机与 `plan_context` 拼法：期望值照图形版 `planActions.ts` / `planHelpers.ts` /
//! `PlanCard.tsx` 手写。

use serde_json::json;

use super::*;

fn raw() -> Value {
    json!({
        "plan_id": "p1",
        "title": "Ship",
        "summary": "Do it",
        "status": "awaiting_confirmation",
        "original_request": "build it",
        "todos": [
            {"id": "t1", "content": "one", "status": "pending"},
            {"id": "t2", "content": "two", "status": "awaiting_review"},
        ],
        "assumptions": ["A1"],
        "open_questions": ["Q1", "Q2"],
        "answered_questions": {"Q0": "old", "Q1": "stale"},
    })
}

fn card() -> PlanCard {
    PlanCard::parse(&raw()).expect("plan")
}

#[test]
fn parse_requires_id_and_title() {
    assert!(PlanCard::parse(&json!({"title": "x"})).is_none());
    assert!(PlanCard::parse(&json!({"plan_id": "p"})).is_none());
    let card = card();
    assert_eq!(card.steps.len(), 2);
    assert_eq!(card.steps[1].state, TodoState::Active);
    assert_eq!(card.questions, vec!["Q1", "Q2"]);
    assert_eq!(card.answers, vec!["", ""]);
    assert_eq!(card.assumptions, vec!["A1"]);
}

#[test]
fn status_machine_follows_frontend() {
    let mut card = card();
    assert!(card.executable());
    assert!(!card.can_execute());
    assert_eq!(card.status_key(), "chat:plan.status.pendingInfo");
    card.answers = vec!["yes".into(), " no ".into()];
    assert!(card.can_execute());
    assert_eq!(card.status_key(), "chat:plan.status.pendingConfirm");
    card.set_status(PlanStatus::Executing);
    assert_eq!(card.raw["status"], "executing");
    // 非 harness 的执行中按已交给执行显示，不能再执行。
    assert_eq!(card.effective(), PlanStatus::HandedOff);
    assert!(!card.executable());
    assert_eq!(card.status_key(), "chat:plan.status.handedOff");
    card.harness = true;
    assert_eq!(card.status_key(), "chat:plan.status.executing");
    card.set_status(PlanStatus::Superseded);
    assert_eq!(card.status_key(), "chat:plan.status.superseded");
    assert!(!card.executable());
}

#[test]
fn unknown_status_is_not_executable() {
    let mut value = raw();
    value["status"] = json!("weird");
    let card = PlanCard::parse(&value).unwrap();
    assert!(!card.executable());
    value["status"] = json!("");
    assert!(PlanCard::parse(&value).unwrap().executable());
}

#[test]
fn all_steps_done_reads_completed() {
    let mut value = raw();
    value["todos"] = json!([{"id": "t1", "content": "one", "status": "completed_unverified"}]);
    let card = PlanCard::parse(&value).unwrap();
    assert_eq!(card.status_key(), "chat:plan.status.completed");
}

#[test]
fn execute_context_uses_card_answers_only() {
    let mut card = card();
    assert_eq!(card.execute_request(), "build it");
    // 没答任何题：方案原样。
    assert_eq!(card.execute_context(), raw());
    card.answers = vec!["  yes ".into(), String::new()];
    let context = card.execute_context();
    assert_eq!(context["answered_questions"], json!({"Q1": "yes"}));
    assert!(context.get("intent").is_none());
    assert_eq!(context["plan_id"], "p1");
}

#[test]
fn execute_request_falls_back_when_empty() {
    let mut value = raw();
    value["original_request"] = json!("");
    let card = PlanCard::parse(&value).unwrap();
    assert_eq!(card.execute_request(), EXECUTE_FALLBACK_REQUEST);
    assert_eq!(
        EXECUTE_FALLBACK_REQUEST,
        "\u{8bf7}\u{6309}\u{5df2}\u{786e}\u{8ba4}\u{65b9}\u{6848}\u{5f00}\u{59cb}\u{6267}\u{884c}\u{3002}"
    );
}

#[test]
fn revise_context_merges_answers_and_marks_intent() {
    let mut card = card();
    card.answers = vec!["fresh".into(), String::new()];
    let context = card.revise_context();
    assert_eq!(
        context["answered_questions"],
        json!({"Q0": "old", "Q1": "fresh"})
    );
    assert_eq!(context["intent"], INTENT_REVISE);
    assert_eq!(context["revise_of"], "p1");
    assert_eq!(context["title"], "Ship");
}

#[test]
fn supersedes_ignores_self() {
    let mut value = raw();
    value["supersedes"] = json!("p0");
    assert_eq!(PlanCard::parse(&value).unwrap().supersedes(), Some("p0"));
    value["supersedes"] = json!("p1");
    assert_eq!(PlanCard::parse(&value).unwrap().supersedes(), None);
}

#[test]
fn merge_todo_updates_or_appends() {
    let mut card = card();
    card.merge_todo(&json!({"id": "t1", "status": "completed"}));
    card.merge_todo(&json!({"id": "t3", "content": "three", "status": "pending"}));
    assert_eq!(card.steps.len(), 3);
    assert_eq!(card.steps[0].state, TodoState::Done);
    assert_eq!(card.raw["todos"][0]["content"], "one");
    assert_eq!(card.raw["todos"][2]["id"], "t3");
}

#[test]
fn answers_survive_a_new_version_of_the_same_plan() {
    let mut old = card();
    old.answers = vec!["a1".into(), "a2".into()];
    let mut value = raw();
    value["open_questions"] = json!(["Q2", "Q9"]);
    let mut next = PlanCard::parse(&value).unwrap();
    next.keep_answers_from(&old);
    assert_eq!(next.answers, vec!["a2", ""]);
}
