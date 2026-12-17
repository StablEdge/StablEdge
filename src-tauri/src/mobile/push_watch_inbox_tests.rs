use super::*;

#[test]
fn one_push_per_group_window_and_at_most_six_a_minute() {
    let mut gate = InboxGate::default();
    let start = Instant::now();
    assert!(gate.pass("todo-new", start));
    assert!(
        !gate.pass("todo-new", start),
        "same group waits for the window"
    );
    for n in 1..RATE_MAX {
        assert!(gate.pass(&format!("channel:t{n}"), start), "push {n}");
    }
    assert!(!gate.pass("channel:extra", start), "rate cap drops extras");
    let later = start + GROUP_THROTTLE.max(RATE_WINDOW);
    assert!(
        gate.pass("todo-new", later),
        "window over: group pushes again"
    );
    assert!(gate.pass("channel:extra", later));
}

#[test]
fn item_ids_ride_todo_and_peer_only() {
    let todo = inbox::todo_new(1, "trg_1", "agent", "标题");
    assert_eq!(item_id(&todo).as_deref(), Some("trg_1"));
    let peer = inbox::channel_peer_pending("acc-1", "lark", "oc_1", "张三");
    let key = item_id(&peer).expect("peer key");
    assert_eq!(
        super::super::super::inbox_key::decode(&key),
        Some(("acc-1".into(), "oc_1".into()))
    );
    let no_account = inbox::channel_peer_pending("", "lark", "oc_1", "");
    assert_eq!(item_id(&no_account), None);
    let inbound =
        inbox::channel_inbound("thread-1", "ev1", "lark", "张三", inbox::CONTENT_TEXT, None);
    assert_eq!(item_id(&inbound), None);
}

#[test]
fn todo_and_peer_need_no_switch() {
    assert!(wanted(&inbox::todo_new(1, "trg_1", "agent", "")));
    assert!(wanted(&inbox::channel_peer_pending("a", "lark", "p", "")));
}
