//! 方案帧进对话流：一个方案一张卡、替代、执行收尾、能确认的卡。

use serde_json::{json, Value};

use super::super::{Block, Transcript};
use crate::plan::PlanStatus;

fn plan(id: &str) -> Value {
    json!({
        "plan_id": id, "title": "T", "summary": "S", "status": "awaiting_confirmation",
        "todos": [{"id": "t1", "content": "one", "status": "pending"}],
        "open_questions": ["Q1"],
    })
}

fn status(t: &Transcript, i: usize) -> PlanStatus {
    t.plan_at(i).expect("plan").status
}

#[test]
fn plan_done_adds_one_card_and_becomes_actionable() {
    let mut t = Transcript::default();
    t.apply(&json!({"type": "plan_done", "plan": plan("p1")}));
    assert!(matches!(t.blocks.last(), Some(Block::Plan(_))));
    assert_eq!(t.actionable_plan(), Some(0));
}

#[test]
fn same_id_updates_in_place_and_keeps_answers() {
    let mut t = Transcript::default();
    t.apply(&json!({"type": "plan_done", "plan": plan("p1")}));
    t.plan_at_mut(0).unwrap().answers[0] = "yes".into();
    t.apply(&json!({"type": "plan_execute_started", "plan": plan("p1")}));
    assert_eq!(t.blocks.len(), 1);
    assert_eq!(status(&t, 0), PlanStatus::Executing);
    assert_eq!(t.plan_at(0).unwrap().answers, vec!["yes"]);
    assert_eq!(t.actionable_plan(), None);
}

#[test]
fn revised_plan_supersedes_the_old_card() {
    let mut t = Transcript::default();
    t.apply(&json!({"type": "plan_done", "plan": plan("p1")}));
    let mut next = plan("p2");
    next["supersedes"] = json!("p1");
    t.apply(&json!({"type": "plan_done", "plan": next, "supersedes": "p1"}));
    assert_eq!(status(&t, 0), PlanStatus::Superseded);
    assert_eq!(status(&t, 1), PlanStatus::Awaiting);
    assert_eq!(t.actionable_plan(), Some(1));
}

#[test]
fn settle_hands_off_or_reverts_only_executed_plans() {
    for (succeeded, expected) in [(true, PlanStatus::HandedOff), (false, PlanStatus::Awaiting)] {
        let mut t = Transcript::default();
        t.apply(&json!({"type": "plan_done", "plan": plan("p1")}));
        t.apply(&json!({"type": "plan_done", "plan": plan("p2")}));
        t.set_plan_status("p1", PlanStatus::Executing);
        t.set_plan_status("p2", PlanStatus::Executing);
        t.settle_plans(&["p1".to_owned()], succeeded);
        assert_eq!(status(&t, 0), expected);
        assert_eq!(status(&t, 1), PlanStatus::Executing);
    }
}

#[test]
fn harness_plans_are_not_settled() {
    let mut t = Transcript::default();
    let mut value = plan("p1");
    value["harnessResume"] = json!({"planId": "p1"});
    t.apply(&json!({"type": "plan_execute_started", "plan": value}));
    t.settle_plans(&["p1".to_owned()], true);
    assert_eq!(status(&t, 0), PlanStatus::Executing);
}

#[test]
fn todo_delta_targets_the_named_plan() {
    let mut t = Transcript::default();
    t.apply(&json!({"type": "plan_done", "plan": plan("p1")}));
    t.apply(&json!({"type": "plan_done", "plan": plan("p2")}));
    t.apply(&json!({"type": "todo_delta", "plan_id": "p2", "todo": {"id": "t1", "status": "completed"}}));
    assert_eq!(t.plan_at(0).unwrap().raw["todos"][0]["status"], "pending");
    assert_eq!(t.plan_at(1).unwrap().raw["todos"][0]["status"], "completed");
}

#[test]
fn replay_rebuilds_cards_and_ignores_non_plans() {
    let mut t = Transcript::default();
    t.replay_plan(Some(&plan("p1")));
    t.replay_plan(Some(&json!({"title": "no id"})));
    t.replay_plan(None);
    assert_eq!(t.blocks.len(), 1);
    let mut done = plan("p1");
    done["status"] = json!("handed_off");
    t.replay_plan(Some(&done));
    assert_eq!(t.blocks.len(), 1);
    assert_eq!(t.actionable_plan(), None);
}
