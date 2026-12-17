use super::*;

fn event(kind: AttentionKind, need: Option<&str>, hint: Option<&str>) -> AttentionEvent {
    AttentionEvent {
        kind,
        thread_id: "t1".into(),
        stream_id: "s1".into(),
        need_id: need.map(str::to_owned),
        title_hint: hint.map(str::to_owned),
        body_params: Default::default(),
        dedupe_key: "k".into(),
    }
}

/// 照投递环 `host/delivery/attention_hook.rs::schedule_done` 的形状造一条定时轮提醒。
fn schedule(status: Option<&str>, name: Option<&str>) -> AttentionEvent {
    let mut body_params = std::collections::BTreeMap::new();
    if let Some(status) = status {
        body_params.insert(
            attention::PARAM_SCHEDULE_STATUS.to_owned(),
            status.to_owned(),
        );
    }
    if let Some(name) = name {
        body_params.insert(attention::PARAM_SCHEDULE_NAME.to_owned(), name.to_owned());
    }
    AttentionEvent {
        kind: AttentionKind::ScheduleDone,
        thread_id: "t-sched".into(),
        stream_id: "s-sched".into(),
        need_id: None,
        title_hint: None,
        body_params,
        dedupe_key: "thread-schedule-run:run-1".into(),
    }
}

/// 会推的种类（`NeedResolved` 不推，另测）。
const KINDS: [AttentionKind; 8] = [
    AttentionKind::TurnCompleted,
    AttentionKind::TurnFailed,
    AttentionKind::ApprovalPending,
    AttentionKind::QuestionPending,
    AttentionKind::DecisionPending,
    AttentionKind::ScheduleDone,
    AttentionKind::TaskNotify,
    AttentionKind::PlanConfirmPending,
];
const SCHEDULE_STATUSES: [&str; 4] = ["succeeded", "failed", "needs_attention", "skipped"];

#[test]
fn kinds_map_like_the_frontend() {
    let kind = |kind| push_kind(&event(kind, None, None));
    assert_eq!(
        kind(AttentionKind::ApprovalPending),
        Some(PushKind::Approval)
    );
    assert_eq!(
        kind(AttentionKind::QuestionPending),
        Some(PushKind::Question)
    );
    assert_eq!(kind(AttentionKind::TurnFailed), Some(PushKind::Failed));
    assert_eq!(kind(AttentionKind::TurnCompleted), Some(PushKind::Done));
    assert_eq!(
        kind(AttentionKind::DecisionPending),
        Some(PushKind::Question)
    );
    assert_eq!(
        kind(AttentionKind::PlanConfirmPending),
        Some(PushKind::Question)
    );
    assert_eq!(
        kind(AttentionKind::NeedResolved),
        None,
        "withdrawals are not pushed"
    );
    assert_eq!(kind(AttentionKind::TaskNotify), Some(PushKind::Done));
    assert_eq!(kind(AttentionKind::TodoNew), Some(PushKind::TodoNew));
    assert_eq!(
        kind(AttentionKind::ChannelPeerPending),
        Some(PushKind::ChannelPeer)
    );
    assert_eq!(
        kind(AttentionKind::ChannelInbound),
        Some(PushKind::ChannelInbound)
    );
    assert_eq!(kind(AttentionKind::NoticePending), Some(PushKind::Notice));
    let scheduled = |status| push_kind(&schedule(Some(status), None));
    assert_eq!(scheduled("succeeded"), Some(PushKind::Done));
    assert_eq!(scheduled("needs_attention"), Some(PushKind::Done));
    assert_eq!(scheduled("failed"), Some(PushKind::Failed));
    assert_eq!(scheduled("skipped"), Some(PushKind::Done));
}

#[test]
fn titles_render_in_zh_and_en() {
    let approval = event(AttentionKind::ApprovalPending, None, None);
    assert_eq!(render("zh-CN", &title_key(&approval)), "需要你确认");
    let done = event(
        AttentionKind::TurnCompleted,
        None,
        Some(attention::TITLE_TURN_COMPLETED),
    );
    assert_eq!(render("zh-CN", &title_key(&done)), "任务完成");
    assert_eq!(render("en-US", UNTITLED_KEY), "New conversation");
    let plan = event(AttentionKind::PlanConfirmPending, None, None);
    assert_eq!(render("zh-CN", &title_key(&plan)), "待确认");
    let hints = [
        attention::TITLE_TURN_REPLIED,
        attention::TITLE_TURN_COMPLETED,
        attention::TITLE_TURN_PENDING,
        crate::host::attention_schedule::TITLE_SCHEDULE_UNTITLED,
    ];
    let keys = KINDS
        .iter()
        .map(|kind| title_key(&event(*kind, None, None)))
        .chain(
            SCHEDULE_STATUSES
                .iter()
                .map(|status| title_key(&schedule(Some(status), None))),
        )
        .chain(hints.iter().map(|hint| (*hint).to_owned()));
    for key in keys {
        assert_ne!(render("zh-CN", &key), key, "missing zh-CN text for {key}");
        assert_ne!(render("en-US", &key), key, "missing en-US text for {key}");
    }
}

fn pushed(kind: AttentionKind, need: Option<&str>) -> Notice {
    notice(&event(kind, need, None), "t".into(), "b".into()).expect("pushed kind")
}

#[test]
fn notice_keeps_need_only_for_hitl() {
    let approval = pushed(AttentionKind::ApprovalPending, Some("a:p1"));
    assert_eq!(approval.need_id.as_deref(), Some("a:p1"));
    assert_eq!(approval.conversation_id.as_deref(), Some("t1"));
    let done = pushed(AttentionKind::TurnCompleted, Some("x"));
    assert_eq!(done.need_id, None);
    assert_eq!(done.kind, PushKind::Done);
    let decision = pushed(AttentionKind::DecisionPending, Some("d:tq_1"));
    assert_eq!(decision.need_id.as_deref(), Some("d:tq_1"));
    assert_eq!(decision.kind, PushKind::Question);
    // 手机的待处理里没有方案确认，`p:` 不带过去。
    let plan = pushed(AttentionKind::PlanConfirmPending, Some("p:pl1"));
    assert_eq!(plan.kind, PushKind::Question);
    assert_eq!(plan.need_id, None);
    let resolved = event(AttentionKind::NeedResolved, Some("p:pl1"), None);
    assert!(notice(&resolved, "t".into(), "b".into()).is_none());
    assert_eq!(approval.item_id, None);
}

/// 收件类（D9）：待办、等批准带 `x`、不带对话；来信带对话、不带 `x`。
#[test]
fn inbox_notices_carry_item_or_conversation() {
    use crate::host::attention_inbox as inbox;
    let todo = inbox::todo_new(1, "trg_1", "agent", "标题");
    let todo = notice(&todo, "t".into(), "b".into()).expect("todo pushed");
    assert_eq!(todo.kind, PushKind::TodoNew);
    assert_eq!(todo.item_id.as_deref(), Some("trg_1"));
    assert_eq!(todo.conversation_id, None);
    let peer = inbox::channel_peer_pending("acc-1", "lark", "oc_1", "");
    let peer = notice(&peer, "t".into(), "".into()).expect("peer pushed");
    assert_eq!(peer.kind, PushKind::ChannelPeer);
    assert!(peer.item_id.is_some() && peer.need_id.is_none());
    let inbound = inbox::channel_inbound("thread-1", "ev1", "lark", "", inbox::CONTENT_FILE, None);
    let inbound = notice(&inbound, "t".into(), "".into()).expect("inbound pushed");
    assert_eq!(inbound.conversation_id.as_deref(), Some("thread-1"));
    assert_eq!(inbound.item_id, None);
}

#[tokio::test]
async fn published_schedule_done_renders_the_schedule_title() {
    let mut events = attention::subscribe();
    let sent = schedule(Some("succeeded"), Some("日报"));
    attention::publish(sent.clone());
    let got = loop {
        let event = events.recv().await.expect("published event");
        if event.dedupe_key == sent.dedupe_key {
            break event;
        }
    };
    assert_eq!(got, sent);
    assert_eq!(title("zh-CN", &got), "定时任务已完成：日报");
    assert_eq!(title("en-US", &got), "Scheduled run done: 日报");
    assert_eq!(
        notice(&got, "t".into(), "b".into()).map(|notice| notice.kind),
        Some(PushKind::Done)
    );
}

#[test]
fn schedule_titles_follow_the_outcome() {
    let titled = |status: Option<&str>, name: Option<&str>| {
        let event = schedule(status, name);
        (title("zh-CN", &event), title("en-US", &event))
    };
    let pair = |zh: &str, en: &str| (zh.to_owned(), en.to_owned());
    assert_eq!(
        titled(Some("needs_attention"), Some("日报")),
        pair("定时任务需要你处理：日报", "Scheduled run needs you: 日报")
    );
    assert_eq!(
        titled(Some("failed"), Some("日报")),
        pair("定时任务失败：日报", "Scheduled run failed: 日报")
    );
    assert_eq!(
        titled(Some("skipped"), Some("日报")),
        pair("定时任务已跳过：日报", "Scheduled run skipped: 日报")
    );
    assert_eq!(
        titled(Some("succeeded"), Some("  ")),
        pair(
            "定时任务已完成：对话定时",
            "Scheduled run done: Chat schedule"
        )
    );
    // 没带状态（投递环一定带，兑底）按「已完成」。
    assert_eq!(
        titled(None, None),
        pair(
            "定时任务已完成：对话定时",
            "Scheduled run done: Chat schedule"
        )
    );
    // 非定时轮不插值。
    let replied = event(AttentionKind::TurnCompleted, None, None);
    assert_eq!(
        title("zh-CN", &replied),
        render("zh-CN", attention::TITLE_TURN_REPLIED)
    );
}

/// 任务图 notify 节点：标题正文是原文、空标题按语言退回「任务」、不带对话。
#[test]
fn task_notify_uses_the_node_text_without_a_conversation() {
    let event = attention::task_notify("task-1", "run-1", "notify_1", "日报", "已完成");
    assert_eq!(title("zh-CN", &event), "日报");
    let pushed =
        notice(&event, title("en-US", &event), "已完成".into()).expect("task notify is pushed");
    assert_eq!(pushed.kind, PushKind::Done);
    assert_eq!(pushed.conversation_id, None);
    assert_eq!(pushed.need_id, None);
    let untitled = attention::task_notify("task-1", "run-1", "notify_2", "", "");
    assert_eq!(title("zh-CN", &untitled), "任务");
    assert_eq!(title("en-US", &untitled), "Task");
}

/// 前端定时收件箱 / ts 模式手机推送用的那组文案（`tasks` 的 `threadSchedule.notify.*`）。
const WINDOW_TASKS: [(&str, &str); 2] = [
    (
        "zh-CN",
        include_str!("../../../src/i18n/locales/zh-CN/tasks.json"),
    ),
    (
        "en-US",
        include_str!("../../../src/i18n/locales/en-US/tasks.json"),
    ),
];

#[test]
fn schedule_titles_match_the_window_wording() {
    for (locale, raw) in WINDOW_TASKS {
        let tasks: serde_json::Value = serde_json::from_str(raw).expect("tasks.json");
        let text = |key: &str| tasks[key].as_str().expect(key).to_owned();
        let untitled = text("threadSchedule.notify.untitled");
        for status in ["succeeded", "needs_attention", "failed"] {
            let template = text(&format!("threadSchedule.notify.{status}.title"));
            for (name, shown) in [(Some("日报"), "日报"), (None, untitled.as_str())] {
                let expected = template.replace("{{name}}", shown);
                assert_eq!(title(locale, &schedule(Some(status), name)), expected);
            }
        }
    }
}

#[test]
fn recent_keys_drop_repeats_and_stay_bounded() {
    let mut recent = RecentKeys::default();
    assert!(recent.first_time("approval:p1"));
    assert!(!recent.first_time("approval:p1"));
    for n in 0..(RECENT_KEYS_MAX * 2) {
        assert!(recent.first_time(&format!("k{n}")));
    }
    assert!(recent.0.len() <= RECENT_KEYS_MAX);
    assert!(recent.first_time("approval:p1"), "old keys age out");
}

#[test]
fn host_pushes_without_window_or_when_window_hands_over_projection() {
    assert!(decide(false, false), "terminal host pushes");
    assert!(decide(true, true), "window on host projection: host pushes");
    assert!(
        !decide(true, false),
        "window projection (ts): frontend pushes"
    );
}
