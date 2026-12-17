use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use super::resume::{abandon_outcome, card_action, is_stale_error, is_stale_frame, AbandonOutcome};
use super::*;
use crate::protocol::codes;

fn plan_frame() -> Value {
    json!({
        "type": "harness_plan",
        "revision": 1,
        "plan": {
            "plan_id": "p1",
            "title": "整理报表",
            "todos": [
                {"id": "t1", "content": "读数据", "status": "pending"},
                {"id": "t2", "content": "出图", "status": "pending"},
                {"id": "t3", "content": "  ", "status": "pending"},
            ],
        },
    })
}

fn state_with_plan() -> HarnessState {
    let mut state = HarnessState::default();
    assert!(state.on_frame(&plan_frame()));
    state
}

fn key(code: KeyCode, modifiers: KeyModifiers) -> KeyEvent {
    KeyEvent::new(code, modifiers)
}

#[test]
fn step_status_wire_mapping() {
    assert_eq!(StepStatus::from_wire("in_progress"), StepStatus::Running);
    assert_eq!(
        StepStatus::from_wire("awaiting_review"),
        StepStatus::Reviewing
    );
    assert_eq!(
        StepStatus::from_wire("revision_required"),
        StepStatus::Rework
    );
    assert_eq!(StepStatus::from_wire("completed"), StepStatus::Done);
    assert_eq!(
        StepStatus::from_wire("forced_pass"),
        StepStatus::DoneUnverified
    );
    assert_eq!(
        StepStatus::from_wire("completed_unverified"),
        StepStatus::DoneUnverified
    );
    assert_eq!(StepStatus::from_wire("weird"), StepStatus::Pending);
    assert!(StepStatus::DoneUnverified.is_done());
    assert_eq!(StepStatus::Pending.tag_key(), None);
    assert_eq!(
        StepStatus::Running.tag_key(),
        Some("chat:plan.status.executing")
    );
}

#[test]
fn plan_frame_starts_first_step() {
    let state = state_with_plan();
    let p = state.progress.as_ref().expect("progress");
    assert_eq!(p.harness_id, "p1");
    assert_eq!(p.title, "整理报表");
    assert_eq!(p.steps.len(), 2, "empty step dropped");
    assert_eq!(p.steps[0].status, StepStatus::Running);
    assert_eq!(p.current_step().map(|(i, _)| i), Some(0));
    assert!(state.docked(true).is_some());
    assert!(state.docked(false).is_none(), "only while a turn runs");
}

#[test]
fn non_plan_frames_need_a_plan_first() {
    let mut state = HarnessState::default();
    let frame = json!({"type": "todo_status", "todo_id": "t1", "status": "completed"});
    assert!(!state.on_frame(&frame));
    assert!(state.progress.is_none());
    assert!(!state.on_frame(&json!({"type": "token", "content": "x"})));
}

#[test]
fn todo_status_patches_by_id_or_index() {
    let mut state = state_with_plan();
    state.on_frame(&json!({"type": "todo_status", "todo_id": "t1", "status": "completed"}));
    state.on_frame(&json!({"type": "todo_status", "index": 1, "status": "awaiting_review"}));
    let p = state.progress.as_ref().expect("progress");
    assert_eq!(p.steps[0].status, StepStatus::Done);
    assert_eq!(p.steps[1].status, StepStatus::Reviewing);
    assert_eq!(p.done_count(), 1);
    assert_eq!(p.current_step().map(|(i, _)| i), Some(1));
}

#[test]
fn executor_todos_and_checkpoint_follow_plan_id() {
    let mut state = state_with_plan();
    let subs = json!({
        "type": "executor_todo_update", "plan_id": "p1", "parent_todo_id": "t1",
        "todos": [{"id": "s1", "content": "打开文件", "activeForm": "正在打开文件", "status": "in_progress"}],
    });
    assert!(state.on_frame(&subs));
    let other = json!({"type": "harness_checkpoint", "plan_id": "p9", "revision": 7});
    assert!(!state.on_frame(&other), "other plan ignored");
    let checkpoint = json!({
        "type": "harness_checkpoint", "plan_id": "p1", "revision": 4, "lifecycle": "active",
        "current_todo_id": "t1", "current_todo_status": "revision_required",
    });
    assert!(state.on_frame(&checkpoint));
    let p = state.progress.as_ref().expect("progress");
    assert_eq!(p.revision, 4);
    assert_eq!(p.steps[0].status, StepStatus::Rework);
    assert_eq!(
        p.current_sub().map(|t| t.doing().to_owned()).as_deref(),
        Some("正在打开文件")
    );
}

#[test]
fn summary_and_terminal_lifecycle_undock() {
    let mut state = state_with_plan();
    state.on_frame(&json!({"type": "harness_summary", "plan_id": "p1", "summary": "好了"}));
    assert!(state.docked(true).is_none());
    let mut state = state_with_plan();
    state.on_frame(&json!({"type": "harness_checkpoint", "plan_id": "p1", "revision": 2, "lifecycle": "abandoned"}));
    assert!(state.docked(true).is_none());
}

fn active(resumable: bool, lifecycle: &str, interrupted: bool) -> Value {
    json!({"harness": {
        "harness_id": "p1", "revision": 5, "lifecycle": lifecycle, "resumable": resumable,
        "interrupted": interrupted, "title": "整理报表", "current_step_index": 1,
        "current_step_id": "", "current_step_status": "in_progress",
        "steps": [
            {"id": "t1", "content": "读数据", "status": "completed"},
            {"id": "t2", "content": "出图", "status": "in_progress"},
        ],
        "sub_steps": [],
    }})
}

#[test]
fn card_only_for_resumable_active_harness() {
    let card = ResumeCard::from_active(&active(true, "active", true)).expect("card");
    assert_eq!(card.harness_id, "p1");
    assert_eq!(card.revision, 5);
    assert_eq!(card.step, "出图", "falls back to current_step_index");
    assert_eq!((card.done, card.total), (1, 2));
    assert!(card.interrupted);
    assert!(ResumeCard::from_active(&active(false, "active", true)).is_none());
    assert!(ResumeCard::from_active(&active(true, "abandoned", true)).is_none());
    assert!(ResumeCard::from_active(&json!({"harness": null})).is_none());
}

#[test]
fn host_result_wins_for_card_and_seeds_progress() {
    let mut state = HarnessState::default();
    state.on_active(&active(true, "active", false));
    assert!(state.card.is_some());
    let seeded = state.progress.as_ref().expect("seeded");
    assert_eq!(seeded.current_step().map(|(i, _)| i), Some(1));
    // 同一份方案：留着流里看到的进度，只跟上修订号。
    let mut state = state_with_plan();
    state.on_active(&active(true, "active", false));
    let p = state.progress.as_ref().expect("progress");
    assert_eq!(p.revision, 5);
    assert_eq!(p.steps[0].status, StepStatus::Running);
    // 图形版已放弃：卡片和进度都按宿主清掉。
    state.on_active(&json!({"harness": null}));
    assert!(state.card.is_none());
    assert!(state.progress.is_none());
}

#[test]
fn stale_error_frame_sets_flag() {
    let mut state = HarnessState::default();
    state.on_frame(&json!({"type": "error", "category": "harness_stale_revision"}));
    assert!(state.stale_resume);
    state.clear();
    assert!(!state.stale_resume);
}

#[test]
fn resume_extras_carry_plan_and_revision() {
    let card = ResumeCard::from_active(&active(true, "active", false)).expect("card");
    let extras = card.resume_extras("继续");
    assert!(extras.harness_resume);
    assert_eq!(extras.harness_plan_id.as_deref(), Some("p1"));
    assert_eq!(extras.harness_revision, Some(5));
    assert_eq!(extras.display_text.as_deref(), Some("继续"));
    let mut params = json!({});
    extras.apply(&mut params);
    assert_eq!(params["harness_revision"], 5);
}

#[test]
fn card_keys_only_when_idle() {
    let enter = key(KeyCode::Enter, KeyModifiers::NONE);
    let abandon = key(KeyCode::Char('x'), KeyModifiers::CONTROL);
    let esc = key(KeyCode::Esc, KeyModifiers::NONE);
    assert_eq!(card_action(&enter, true), Some(CardAction::Resume));
    assert_eq!(card_action(&abandon, true), Some(CardAction::Abandon));
    assert_eq!(card_action(&esc, true), Some(CardAction::Hide));
    assert_eq!(card_action(&enter, false), None);
    let shift_enter = key(KeyCode::Enter, KeyModifiers::SHIFT);
    assert_eq!(card_action(&shift_enter, true), None);
    let plain_x = key(KeyCode::Char('x'), KeyModifiers::NONE);
    assert_eq!(card_action(&plain_x, true), None);
}

#[test]
fn abandon_error_codes() {
    assert_eq!(
        abandon_outcome(codes::HARNESS_STALE),
        AbandonOutcome::Refresh
    );
    assert_eq!(abandon_outcome(codes::NOT_FOUND), AbandonOutcome::Gone);
    assert_eq!(
        abandon_outcome("TUI_BRIDGE_HARNESS_FAILED"),
        AbandonOutcome::Fail
    );
}

#[test]
fn stale_resume_detection() {
    let frame = json!({"type": "error", "category": "harness_stale_revision", "message": "x"});
    assert!(is_stale_frame(&frame));
    assert!(!is_stale_frame(
        &json!({"type": "error", "message": "boom"})
    ));
    assert!(is_stale_error(
        "409: stale Harness revision: requested 3, current 4"
    ));
    assert!(!is_stale_error("network down"));
}
