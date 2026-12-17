use std::collections::BTreeMap;

use super::*;

const ZH: &str = "zh-CN";
const EN: &str = "en-US";

fn event(kind: AttentionKind, stream: &str, key: &str) -> AttentionEvent {
    AttentionEvent {
        kind,
        thread_id: "t1".into(),
        stream_id: stream.into(),
        need_id: None,
        title_hint: None,
        body_params: BTreeMap::new(),
        dedupe_key: key.into(),
    }
}

fn shown(actions: &[Action]) -> Vec<&NotifyRequest> {
    actions
        .iter()
        .filter_map(|action| match action {
            Action::Show(request) => Some(request.as_ref()),
            Action::Retract { .. } => None,
        })
        .collect()
}

fn retracted(actions: &[Action]) -> Vec<&str> {
    actions
        .iter()
        .filter_map(|action| match action {
            Action::Retract { tag, .. } => Some(tag.as_str()),
            Action::Show(_) => None,
        })
        .collect()
}

#[test]
fn approval_is_action_required_with_the_dedupe_key_as_tag() {
    let mut approval = event(AttentionKind::ApprovalPending, "s1", "approval:a1");
    approval
        .body_params
        .insert(attention::PARAM_TOOL_NAME.into(), "file_create".into());
    let request = request_for(&approval, ZH, Some("整理周报".into()));
    assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
    assert_eq!(request.title, "需要你确认");
    assert_eq!(request.title_key.as_deref(), Some(keys::TITLE_APPROVAL));
    assert_eq!(request.body, "整理周报");
    assert_eq!(request.body_key, None);
    assert_eq!(request.effective_tag(), Some("approval:a1"));
    assert_eq!(request.dedupe_key.as_deref(), Some("approval:a1"));
    assert_eq!(request.params[attention::PARAM_TOOL_NAME], "file_create");
    assert_eq!(request.params[PARAM_THREAD_TITLE], "整理周报");
    assert!(!request.background_only);
    assert!(
        request.view_label.is_none(),
        "terminal toasts have no view button"
    );
    assert!(matches!(
        request.target,
        Some(DesktopNotifyTarget::Thread { ref thread_id, .. }) if thread_id == "t1"
    ));
}

#[test]
fn untitled_thread_uses_the_untitled_key_as_body() {
    let done = event(AttentionKind::TurnCompleted, "s1", "t1:stream-done:s1");
    let request = request_for(&done, EN, None);
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    assert!(request.background_only);
    assert_eq!(request.body, "New conversation");
    assert_eq!(request.body_key.as_deref(), Some(keys::UNTITLED));
    assert_eq!(
        request.title_key.as_deref(),
        Some(attention::TITLE_TURN_REPLIED)
    );
    assert!(!request.params.contains_key(PARAM_THREAD_TITLE));
}

#[test]
fn title_hint_wins_and_failures_have_their_own_title() {
    let mut done = event(AttentionKind::TurnCompleted, "s1", "t1:stream-done:s1");
    done.title_hint = Some(attention::TITLE_TURN_COMPLETED.into());
    assert_eq!(request_for(&done, ZH, None).title, "任务完成");
    let failed = event(AttentionKind::TurnFailed, "s2", "t1:stream-failed:s2");
    let request = request_for(&failed, ZH, None);
    assert_eq!(request.title, "运行失败");
    assert_eq!(request.kind, DesktopNotifyKind::Info);
}

#[test]
fn turn_end_retracts_the_needs_of_that_stream_only() {
    let mut triggers = Triggers::default();
    let approval = event(AttentionKind::ApprovalPending, "s1", "approval:a1");
    let question = event(AttentionKind::QuestionPending, "s1", "question:q1");
    let other = event(AttentionKind::ApprovalPending, "s2", "approval:a2");
    for need in [&approval, &question, &other, &approval] {
        let actions = triggers.on_event(need, ZH, None);
        assert_eq!(shown(&actions).len(), 1);
        assert!(retracted(&actions).is_empty());
    }
    let done = event(AttentionKind::TurnCompleted, "s1", "t1:stream-done:s1");
    let actions = triggers.on_event(&done, ZH, None);
    assert_eq!(retracted(&actions), ["approval:a1", "question:q1"]);
    assert_eq!(shown(&actions).len(), 1);
    assert!(
        matches!(actions.last(), Some(Action::Show(_))),
        "retract before the turn notification"
    );
    let again = triggers.on_event(&done, ZH, None);
    assert!(retracted(&again).is_empty());
    let failed = event(AttentionKind::TurnFailed, "s2", "t1:stream-failed:s2");
    assert_eq!(
        retracted(&triggers.on_event(&failed, ZH, None)),
        ["approval:a2"]
    );
}

/// 待确定问题同提问但不随轮次撤回；定时轮结束是纯信息、标题带任务名，并撤回那条流挂着的卡。
#[test]
fn decisions_outlive_the_turn_and_schedule_end_is_titled_by_status() {
    let mut triggers = Triggers::default();
    let decision = event(AttentionKind::DecisionPending, "s1", "d:q9");
    let actions = triggers.on_event(&decision, ZH, None);
    let request = shown(&actions)[0];
    assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
    assert_eq!(request.title_key.as_deref(), Some(keys::TITLE_QUESTION));
    let approval = event(AttentionKind::ApprovalPending, "s1", "approval:a1");
    triggers.on_event(&approval, ZH, None);
    let mut scheduled = event(AttentionKind::ScheduleDone, "s1", "t1:schedule:r1");
    scheduled.body_params.insert(
        attention::PARAM_SCHEDULE_STATUS.into(),
        attention::SCHEDULE_FAILED.into(),
    );
    scheduled
        .body_params
        .insert(attention::PARAM_SCHEDULE_NAME.into(), " 晨报 ".into());
    let actions = triggers.on_event(&scheduled, ZH, None);
    assert_eq!(retracted(&actions), ["approval:a1"]);
    let request = shown(&actions)[0];
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    assert_eq!(request.title, "定时任务失败：晨报");
    assert_eq!(request.params[attention::TEMPLATE_SCHEDULE_NAME], "晨报");
    scheduled.body_params.clear();
    assert_eq!(
        request_for(&scheduled, ZH, None).title,
        "定时任务已完成：对话定时"
    );
}

/// 任务图 notify 节点：原文标题正文、无目标、不撤回别的卡、用户在看时也提醒。
#[test]
fn task_notify_shows_the_node_text_and_leaves_pending_cards() {
    let mut triggers = Triggers::default();
    let approval = event(AttentionKind::ApprovalPending, "s1", "approval:a1");
    triggers.on_event(&approval, ZH, None);
    let notify = attention::task_notify("task-1", "run-1", "notify_1", "日报", "已完成");
    let actions = triggers.on_event(&notify, ZH, None);
    assert!(retracted(&actions).is_empty());
    let request = shown(&actions)[0];
    assert_eq!(request.title, "日报");
    assert_eq!(request.body, "已完成");
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    assert!(!request.background_only);
    assert!(request.target.is_none());
    assert_eq!(request.title_key, None);
    assert_eq!(request.effective_tag(), Some("task-notify:run-1:notify_1"));
    let untitled = attention::task_notify("task-1", "run-1", "notify_2", " ", "");
    let request = request_for(&untitled, EN, None);
    assert_eq!(request.title, "Task");
    assert_eq!(
        request.title_key.as_deref(),
        Some(attention::TITLE_TASK_UNTITLED)
    );
}

/// 方案确认：待处理、标题正文同前端，tag 是去重键；不随轮次撤回，收到 NeedResolved 才撤回。
#[test]
fn plan_confirm_is_withdrawn_by_need_resolved_only() {
    let mut triggers = Triggers::default();
    let mut plan = event(AttentionKind::PlanConfirmPending, "s1", "plan:t1:turn-1");
    plan.title_hint = Some(attention::TITLE_PLAN_PENDING.into());
    plan.need_id = Some("p:pl1".into());
    let actions = triggers.on_event(&plan, ZH, Some("整理周报".into()));
    let request = shown(&actions)[0];
    assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
    assert!(!request.background_only);
    assert_eq!(request.title, "待确认");
    assert_eq!(request.body, "方案已生成，请查看并确认是否执行");
    assert_eq!(
        request.body_key.as_deref(),
        Some(attention::BODY_PLAN_PENDING)
    );
    assert_eq!(request.effective_tag(), Some("plan:t1:turn-1"));
    assert_eq!(request_for(&plan, EN, None).title, "Awaiting confirmation");
    // 没给提示时按种类也是「待确认」。
    plan.title_hint = None;
    assert_eq!(request_for(&plan, ZH, None).title, "待确认");

    let done = event(AttentionKind::TurnCompleted, "s1", "t1:stream-done:s1");
    assert!(retracted(&triggers.on_event(&done, ZH, None)).is_empty());
    let resolved = event(AttentionKind::NeedResolved, "s2", "plan:t1:turn-1");
    let actions = triggers.on_event(&resolved, ZH, None);
    assert_eq!(retracted(&actions), ["plan:t1:turn-1"]);
    assert!(shown(&actions).is_empty());
}

#[test]
fn tracked_streams_stay_bounded() {
    let mut triggers = Triggers::default();
    for n in 0..(TRACKED_STREAMS_MAX * 2) {
        let need = event(
            AttentionKind::ApprovalPending,
            &format!("s{n}"),
            &format!("approval:{n}"),
        );
        triggers.on_event(&need, ZH, None);
    }
    assert!(triggers.pending.len() <= TRACKED_STREAMS_MAX);
    assert!(triggers.order.len() <= TRACKED_STREAMS_MAX);
}
