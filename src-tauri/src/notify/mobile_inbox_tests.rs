use std::time::Instant;

use super::*;
use crate::host::attention_inbox as inbox;
use crate::notify::prefs::Preview;

const LOCALE: &str = "zh-CN";

fn prefs(preview: Preview) -> NotifyPrefs {
    NotifyPrefs {
        preview,
        ..NotifyPrefs::default()
    }
}

#[test]
fn inbox_text_follows_desktop_tags_and_preview_levels() {
    let now = Instant::now();
    let event = inbox::channel_inbound(
        "thread-1",
        "ev-1",
        "lark",
        "张三",
        inbox::CONTENT_TEXT,
        Some("你好"),
    );
    let full = MobileInbox::default()
        .text_with(&event, now, LOCALE, &prefs(Preview::Full))
        .expect("inbox");
    assert_eq!(full.tag, "channel:thread-1");
    assert_eq!(full.body, "你好");
    assert!(full.title.contains("张三"));

    let source = MobileInbox::default()
        .text_with(&event, now, LOCALE, &prefs(Preview::Source))
        .expect("inbox");
    assert_eq!(source.title, full.title);
    assert!(source.body.is_empty());

    let hidden = MobileInbox::default()
        .text_with(&event, now, LOCALE, &prefs(Preview::Hidden))
        .expect("inbox");
    assert!(hidden.body.is_empty() && !hidden.title.contains("张三"));
    assert_eq!(hidden.tag, full.tag);
}

#[test]
fn non_inbox_events_have_no_mobile_inbox_text() {
    let event = crate::host::attention::task_notify("task-1", "run-1", "notify_1", "t", "b");
    let text =
        MobileInbox::default().text_with(&event, Instant::now(), LOCALE, &prefs(Preview::Full));
    assert_eq!(text, None);
}
