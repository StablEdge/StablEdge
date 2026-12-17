use super::*;
use crate::notify::prefs::DndWindow;
use crate::notify::request::NotifyTopic;

const NOON: u16 = 12 * 60;
const NIGHT: u16 = 23 * 60;

fn clock(start: Instant, after_secs: u64, local_minute: u16) -> Clock {
    Clock {
        instant: start + Duration::from_secs(after_secs),
        epoch_ms: 10_000,
        local_minute,
    }
}

fn info(tag: &str) -> NotifyRequest {
    NotifyRequest {
        title: "Agent 新建了 1 条待办".into(),
        body: "整理周报".into(),
        tag: Some(tag.into()),
        topic: Some(NotifyTopic::Todo),
        title_key: Some("chat:osNotify.todoNew.agent".into()),
        body_key: Some("chat:osNotify.todoNew.latest".into()),
        params: BTreeMap::from([("count".to_owned(), "1".to_owned())]),
        ..Default::default()
    }
}

fn action(tag: &str) -> NotifyRequest {
    NotifyRequest {
        kind: DesktopNotifyKind::ActionRequired,
        tag: Some(tag.into()),
        ..Default::default()
    }
}

#[test]
fn master_switch_and_topic_switch_drop() {
    let start = Instant::now();
    let mut throttle = Throttle::default();
    let off = NotifyPrefs {
        enabled: false,
        ..NotifyPrefs::default()
    };
    let now = clock(start, 0, NOON);
    assert_eq!(
        decide(&action("a"), &off, &now, &mut throttle),
        Decision::Drop
    );
    let muted = NotifyPrefs {
        muted: vec![NotifyTopic::Todo],
        ..NotifyPrefs::default()
    };
    assert_eq!(
        decide(&info("todo-new"), &muted, &now, &mut throttle),
        Decision::Drop
    );
    // 没带主题的待处理按 action 判，不受 todo 开关影响。
    assert_eq!(
        decide(&action("a"), &muted, &now, &mut throttle),
        Decision::Show
    );
}

#[test]
fn dnd_quiets_actions_and_drops_info() {
    let start = Instant::now();
    let mut throttle = Throttle::default();
    let prefs = NotifyPrefs {
        dnd_window: Some(DndWindow {
            start: 22 * 60,
            end: 8 * 60,
        }),
        ..NotifyPrefs::default()
    };
    let night = clock(start, 0, NIGHT);
    assert_eq!(
        decide(&action("a"), &prefs, &night, &mut throttle),
        Decision::ShowQuiet
    );
    assert_eq!(
        decide(&info("todo-new"), &prefs, &night, &mut throttle),
        Decision::Drop
    );
    let noon = clock(start, 0, NOON);
    assert_eq!(
        decide(&info("todo-new"), &prefs, &noon, &mut throttle),
        Decision::Show
    );
}

#[test]
fn same_group_within_a_minute_is_quiet_then_banners_again() {
    let start = Instant::now();
    let mut throttle = Throttle::default();
    let prefs = NotifyPrefs::default();
    let group = "channel:t1";
    assert_eq!(
        decide(&info(group), &prefs, &clock(start, 0, NOON), &mut throttle),
        Decision::Show
    );
    assert_eq!(
        decide(&info(group), &prefs, &clock(start, 30, NOON), &mut throttle),
        Decision::ShowQuiet
    );
    // 静默替换不刷新计时：从上一次横幅起满 60 秒就又能弹。
    assert_eq!(
        decide(&info(group), &prefs, &clock(start, 60, NOON), &mut throttle),
        Decision::Show
    );
}

#[test]
fn global_cap_quiets_the_fourth_banner_but_not_actions() {
    let start = Instant::now();
    let mut throttle = Throttle::default();
    let prefs = NotifyPrefs::default();
    for (n, tag) in ["g1", "g2", "g3"].into_iter().enumerate() {
        let now = clock(start, n as u64, NOON);
        assert_eq!(
            decide(&info(tag), &prefs, &now, &mut throttle),
            Decision::Show
        );
    }
    let now = clock(start, 5, NOON);
    assert_eq!(
        decide(&info("g4"), &prefs, &now, &mut throttle),
        Decision::ShowQuiet
    );
    assert_eq!(
        decide(&action("a1"), &prefs, &now, &mut throttle),
        Decision::Show
    );
    let later = clock(start, 61, NOON);
    assert_eq!(
        decide(&info("g5"), &prefs, &later, &mut throttle),
        Decision::Show
    );
}

#[test]
fn present_sets_quiet_and_silent() {
    let prefs = NotifyPrefs::default();
    let mut request = info("todo-new");
    present(&mut request, &prefs, Decision::ShowQuiet, String::new);
    assert!(request.quiet && request.silent);
    let mute = NotifyPrefs {
        sound: false,
        ..NotifyPrefs::default()
    };
    let mut request = info("todo-new");
    present(&mut request, &mute, Decision::Show, String::new);
    assert!(!request.quiet && request.silent);
}

#[test]
fn dropped_todo_and_message_still_count_for_the_terminal() {
    let off = NotifyPrefs {
        enabled: false,
        ..NotifyPrefs::default()
    };
    for topic in [NotifyTopic::Todo, NotifyTopic::Message] {
        let request = NotifyRequest {
            topic: Some(topic),
            ..info("inbox")
        };
        match screened(request, &off, Decision::Drop, String::new) {
            Screened::CountOnly(request) => assert!(request.quiet && request.silent),
            other => panic!("{topic:?} should count, got {other:?}"),
        }
    }
    for topic in [
        NotifyTopic::Conversation,
        NotifyTopic::Action,
        NotifyTopic::Task,
    ] {
        let request = NotifyRequest {
            topic: Some(topic),
            ..info("other")
        };
        assert!(matches!(
            screened(request, &off, Decision::Drop, String::new),
            Screened::Dropped
        ));
    }
}

#[test]
fn count_only_keeps_the_privacy_rewrite() {
    let hidden = NotifyPrefs {
        preview: Preview::Hidden,
        ..NotifyPrefs::default()
    };
    let Screened::CountOnly(request) = screened(info("todo-new"), &hidden, Decision::Drop, || {
        "通用".to_owned()
    }) else {
        panic!("todo should count");
    };
    assert_eq!(request.title, "通用");
    assert!(request.body.is_empty() && request.params.is_empty());
}

#[test]
fn shown_requests_are_delivered_as_decided() {
    let prefs = NotifyPrefs::default();
    let Screened::Deliver(request) =
        screened(info("todo-new"), &prefs, Decision::Show, String::new)
    else {
        panic!("shown request should be delivered");
    };
    assert!(!request.quiet && !request.silent);
}

#[test]
fn preview_levels_rewrite_text() {
    let full = NotifyPrefs::default();
    let mut request = info("todo-new");
    present(&mut request, &full, Decision::Show, || unreachable!());
    assert_eq!(request.body, "整理周报");

    let source = NotifyPrefs {
        preview: Preview::Source,
        ..NotifyPrefs::default()
    };
    let mut request = info("todo-new");
    present(&mut request, &source, Decision::Show, || unreachable!());
    assert_eq!(request.title, "Agent 新建了 1 条待办");
    assert!(request.body.is_empty() && request.body_key.is_none());

    let hidden = NotifyPrefs {
        preview: Preview::Hidden,
        ..NotifyPrefs::default()
    };
    let mut request = info("todo-new");
    present(&mut request, &hidden, Decision::Show, || "通用".to_owned());
    assert_eq!(request.title, "通用");
    assert_eq!(request.title_key.as_deref(), Some(GENERIC_TITLE_KEY));
    assert!(request.body.is_empty() && request.body_key.is_none() && request.params.is_empty());
}
