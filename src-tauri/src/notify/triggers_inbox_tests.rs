use std::time::Duration;

use super::*;

const LOCALE: &str = "zh-CN";

fn conversation_id(request: &NotifyRequest) -> &str {
    match request.target.as_ref() {
        Some(DesktopNotifyTarget::Conversation { id }) => id,
        other => panic!("unexpected target {other:?}"),
    }
}

/// 没有前情（组里第一条）时的通知。
fn first(event: &AttentionEvent) -> Option<NotifyRequest> {
    request_for(event, LOCALE, &mut Tally::default(), Instant::now())
}

#[test]
fn one_new_todo_points_at_the_item_and_shows_its_title() {
    let event = inbox::todo_new(1, "trg_1", IntakeSource::Agent.as_str(), "整理周报");
    let request = first(&event).unwrap();
    assert_eq!(request.title_key.as_deref(), Some(TITLE_TODO_AGENT));
    assert_eq!(request.body, "整理周报");
    assert_eq!(request.body_key, None);
    assert_eq!(request.effective_tag(), Some(TAG_TODO_NEW));
    assert_eq!(request.dedupe_key.as_deref(), Some("todo-new:trg_1"));
    assert_eq!(conversation_id(&request), "issues-pending:trg_1");
    assert_eq!(request.topic(), NotifyTopic::Todo);
    assert_eq!(request.kind, DesktopNotifyKind::Info);
    assert_eq!(request.count(), 1);
}

#[test]
fn several_new_todos_open_the_overview_with_the_latest_line() {
    let event = inbox::todo_new(3, "trg_9", "", "修登录");
    let request = first(&event).unwrap();
    assert_eq!(request.title_key.as_deref(), Some(TITLE_TODO_MIXED));
    assert_eq!(request.body_key.as_deref(), Some(BODY_TODO_LATEST));
    assert_eq!(request.params[TEMPLATE_COUNT], "3");
    assert_eq!(request.params[TEMPLATE_TITLE], "修登录");
    assert_eq!(conversation_id(&request), "issues-pending:");
    assert_eq!(request.count(), 3);
}

#[test]
fn new_todos_add_up_within_the_group_window_and_restart_after_it() {
    let mut tally = Tally::default();
    let start = Instant::now();
    let agent = IntakeSource::Agent.as_str();
    let one = inbox::todo_new(1, "trg_1", agent, "整理周报");
    request_for(&one, LOCALE, &mut tally, start).unwrap();
    let two = inbox::todo_new(2, "trg_2", agent, "修登录");
    let request = request_for(&two, LOCALE, &mut tally, start + Duration::from_secs(30)).unwrap();
    assert_eq!(request.params[TEMPLATE_COUNT], "3");
    assert_eq!(request.title_key.as_deref(), Some(TITLE_TODO_AGENT));
    assert_eq!(conversation_id(&request), "issues-pending:");
    // 桥上的件数是这一条的增量。
    assert_eq!(request.count(), 2);
    // 来源不同就按混合来源写标题。
    let other = inbox::todo_new(1, "trg_3", "github", "发版");
    let later = start + Duration::from_secs(60);
    let request = request_for(&other, LOCALE, &mut tally, later).unwrap();
    assert_eq!(request.params[TEMPLATE_COUNT], "4");
    assert_eq!(request.title_key.as_deref(), Some(TITLE_TODO_MIXED));
    // 上一条过了窗口，从这一条重数。
    let quiet_gap = later + GROUP_THROTTLE;
    let request = request_for(&one, LOCALE, &mut tally, quiet_gap).unwrap();
    assert_eq!(request.params[TEMPLATE_COUNT], "1");
    assert_eq!(request.title_key.as_deref(), Some(TITLE_TODO_AGENT));
    assert_eq!(conversation_id(&request), "issues-pending:trg_1");
}

#[test]
fn peer_pending_is_an_action_with_its_own_group() {
    let event = inbox::channel_peer_pending("acc-1", "lark", "oc_1", "");
    let request = first(&event).unwrap();
    assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
    assert!(!request.background_only);
    assert_eq!(request.effective_tag(), Some("channel-peer:lark:oc_1"));
    assert_eq!(conversation_id(&request), "channel-peer:lark:oc_1");
    assert_eq!(request.topic(), NotifyTopic::Message);
    // 渠道名走 kb 语言包；名字为空时不露出 peer id。
    assert_eq!(request.params[TEMPLATE_PROVIDER], "飞书");
    assert_ne!(request.params[TEMPLATE_PEER], "oc_1");
    assert!(!request.params[TEMPLATE_PEER].is_empty());
}

fn inbound(thread_id: &str, event_id: &str, snippet: &str) -> AttentionEvent {
    inbox::channel_inbound(
        thread_id,
        event_id,
        "lark",
        "张三",
        inbox::CONTENT_TEXT,
        Some(snippet),
    )
}

#[test]
fn inbound_text_uses_the_snippet_and_groups_by_thread() {
    let request = first(&inbound("thread-1", "ev1", "今晚开会")).unwrap();
    assert_eq!(request.body, "今晚开会");
    assert_eq!(request.body_key, None);
    assert_eq!(request.title_key.as_deref(), Some(TITLE_INBOUND));
    assert_eq!(request.params[TEMPLATE_SENDER], "张三");
    assert_eq!(request.effective_tag(), Some("channel:thread-1"));
    assert_eq!(request.thread_id(), Some("thread-1"));
}

#[test]
fn inbound_in_the_same_thread_merges_into_a_count() {
    let mut tally = Tally::default();
    let start = Instant::now();
    request_for(
        &inbound("thread-1", "ev1", "在吗"),
        LOCALE,
        &mut tally,
        start,
    )
    .unwrap();
    // 别的会话各数各的。
    let other = request_for(
        &inbound("thread-2", "ev2", "你好"),
        LOCALE,
        &mut tally,
        start,
    )
    .unwrap();
    assert_eq!(other.title_key.as_deref(), Some(TITLE_INBOUND));
    let next = start + Duration::from_secs(10);
    let request = request_for(
        &inbound("thread-1", "ev3", "今晚开会"),
        LOCALE,
        &mut tally,
        next,
    )
    .unwrap();
    assert_eq!(request.title_key.as_deref(), Some(TITLE_INBOUND_MANY));
    assert_eq!(request.params[TEMPLATE_COUNT], "2");
    assert_eq!(request.body, "今晚开会");
    assert_eq!(request.count(), 1);
}

#[test]
fn inbound_attachments_use_a_placeholder_body() {
    for (kind, key) in [
        (inbox::CONTENT_IMAGE, BODY_IMAGE),
        (inbox::CONTENT_FILE, BODY_FILE),
        (inbox::CONTENT_OTHER, BODY_OTHER),
    ] {
        let event = inbox::channel_inbound("thread-1", "ev1", "unknown", "", kind, None);
        let request = first(&event).unwrap();
        assert_eq!(request.body_key.as_deref(), Some(key));
        // 没有显示名键的渠道直接用 slug。
        assert_eq!(request.params[TEMPLATE_PROVIDER], "unknown");
    }
}

#[test]
fn stream_events_are_not_inbox() {
    let mut event = inbox::todo_new(1, "trg_1", "", "x");
    event.kind = AttentionKind::TurnCompleted;
    assert!(first(&event).is_none());
}

#[test]
fn tally_is_bounded() {
    let mut tally = Tally::default();
    let now = Instant::now();
    for n in 0..(TRACKED_GROUPS_MAX * 2) {
        tally.add(&format!("channel:t{n}"), SINGLE_COUNT, MIXED_SOURCE, now);
    }
    assert!(tally.groups.len() <= TRACKED_GROUPS_MAX);
}
