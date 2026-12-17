use super::*;

fn request(kind: DesktopNotifyKind, tag: Option<&str>) -> NotifyRequest {
    NotifyRequest {
        title: "需要确认 <a&b>".into(),
        body: "file_create".into(),
        target: Some(DesktopNotifyTarget::Thread {
            thread_id: "th-1".into(),
            segment_id: None,
        }),
        dedupe_key: Some("th-1:approval:a1".into()),
        background_only: true,
        kind,
        tag: tag.map(str::to_owned),
        view_label: Some("查看".into()),
        dismiss_label: Some("关闭".into()),
        ..Default::default()
    }
}

#[test]
fn action_required_maps_to_reminder_with_view_and_dismiss_buttons() {
    let spec = build_toast(&request(
        DesktopNotifyKind::ActionRequired,
        Some("approval:a1"),
    ));
    assert!(spec.xml.contains(r#"scenario="reminder""#));
    assert!(!spec.xml.contains("duration="));
    assert!(spec.xml.contains(r#"launch="view""#));
    assert!(spec
        .xml
        .contains(r#"<action content="查看" arguments="view" activationType="foreground"/>"#));
    assert!(spec
        .xml
        .contains(r#"<action content="关闭" arguments="dismiss" activationType="system"/>"#));
    assert!(spec.xml.contains("需要确认 &lt;a&amp;b&gt;"));
}

#[test]
fn reminder_keeps_a_button_even_without_labels() {
    let xml = toast_xml(
        DesktopNotifyKind::ActionRequired,
        "t",
        "b",
        ToastLabels::default(),
        false,
    );
    assert!(xml.contains(r#"<action content="" arguments="dismiss" activationType="system"/>"#));
    assert!(!xml.contains(r#"arguments="view" activationType"#));
}

#[test]
fn quiet_suppresses_the_popup_and_silent_mutes() {
    let plain = build_toast(&request(DesktopNotifyKind::Info, Some("todo-new")));
    assert!(!plain.suppress_popup);
    assert!(!plain.xml.contains("<audio"));
    let mut quiet = request(DesktopNotifyKind::Info, Some("todo-new"));
    quiet.quiet = true;
    quiet.silent = true;
    let spec = build_toast(&quiet);
    assert!(spec.suppress_popup);
    assert!(spec.xml.ends_with(r#"<audio silent="true"/></toast>"#));
}

#[test]
fn info_maps_to_long_duration_without_buttons() {
    let spec = build_toast(&request(DesktopNotifyKind::Info, None));
    assert!(spec.xml.contains(r#"duration="long""#));
    assert!(!spec.xml.contains("scenario="));
    assert!(!spec.xml.contains("<actions>"));
}

#[test]
fn identity_uses_tag_and_thread_group() {
    let spec = build_toast(&request(
        DesktopNotifyKind::ActionRequired,
        Some("approval:a1"),
    ));
    assert_eq!(
        spec.identity,
        Some(ToastIdentity {
            tag: "approval:a1".into(),
            group: "th-1".into(),
        })
    );
}

#[test]
fn identity_falls_back_to_dedupe_key_then_global_group() {
    let spec = build_toast(&request(DesktopNotifyKind::Info, Some("  ")));
    assert_eq!(spec.identity.unwrap().tag, "th-1:approval:a1");

    let identity = toast_identity(Some("task-run:r1"), None).unwrap();
    assert_eq!(identity.group, TOAST_GROUP_GLOBAL);
    assert!(toast_identity(None, None).is_none());
}

#[test]
fn distinct_cards_get_distinct_identities() {
    let target = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: None,
    };
    let a = toast_identity(Some("approval:a1"), Some(&target));
    let b = toast_identity(Some("approval:a2"), Some(&target));
    assert_ne!(a, b);
}

#[test]
fn long_ids_are_truncated_to_the_limit_and_stay_unique() {
    let base = "question:".to_owned() + &"x".repeat(TOAST_ID_MAX_UTF16);
    let one = bounded_toast_id(&(base.clone() + "1"));
    let two = bounded_toast_id(&(base + "2"));
    assert_eq!(one.encode_utf16().count(), TOAST_ID_MAX_UTF16);
    assert_eq!(two.encode_utf16().count(), TOAST_ID_MAX_UTF16);
    assert_ne!(one, two);
    assert_eq!(
        one,
        bounded_toast_id(&("question:".to_owned() + &"x".repeat(TOAST_ID_MAX_UTF16) + "1"))
    );
}

#[test]
fn truncation_counts_utf16_units_for_wide_chars() {
    let raw = "问".repeat(TOAST_ID_MAX_UTF16 + 1);
    let bounded = bounded_toast_id(&raw);
    assert!(bounded.encode_utf16().count() <= TOAST_ID_MAX_UTF16);
    let short = "问".repeat(TOAST_ID_MAX_UTF16);
    assert_eq!(bounded_toast_id(&short), short);
}

#[test]
fn retract_identity_matches_send_identity() {
    let sent = build_toast(&request(
        DesktopNotifyKind::ActionRequired,
        Some("approval:a1"),
    ));
    let target = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: None,
    };
    assert_eq!(
        sent.identity,
        toast_identity(Some("approval:a1"), Some(&target))
    );
}

fn conversation(id: &str) -> DesktopNotifyTarget {
    DesktopNotifyTarget::Conversation { id: id.into() }
}

#[test]
fn conversation_group_is_prefixed_and_never_collides_with_a_thread() {
    let conv = toast_identity(Some("colleague-share:n1"), Some(&conversation("th-1"))).unwrap();
    assert_eq!(conv.group, format!("{TOAST_GROUP_CONVERSATION_PREFIX}th-1"));
    let thread = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: None,
    };
    let same_name = toast_identity(Some("colleague-share:n1"), Some(&thread)).unwrap();
    assert_ne!(conv.group, same_name.group);
    assert_eq!(
        toast_identity(Some("t"), Some(&conversation("colleague:s1")))
            .unwrap()
            .group,
        "conv:colleague:s1"
    );
}

#[test]
fn empty_conversation_id_falls_back_to_the_global_group() {
    let identity = toast_identity(Some("t"), Some(&conversation(""))).unwrap();
    assert_eq!(identity.group, TOAST_GROUP_GLOBAL);
}

#[test]
fn long_conversation_ids_are_truncated_and_stay_stable() {
    let long = "colleague:".to_owned() + &"u".repeat(TOAST_ID_MAX_UTF16);
    let one = toast_identity(Some("t"), Some(&conversation(&(long.clone() + "1")))).unwrap();
    let two = toast_identity(Some("t"), Some(&conversation(&(long.clone() + "2")))).unwrap();
    assert_eq!(one.group.encode_utf16().count(), TOAST_ID_MAX_UTF16);
    assert!(one.group.starts_with(TOAST_GROUP_CONVERSATION_PREFIX));
    assert_ne!(one.group, two.group);
    assert_eq!(
        one,
        toast_identity(Some("t"), Some(&conversation(&(long + "1")))).unwrap()
    );
}

#[test]
fn segment_anchor_does_not_change_the_toast_group() {
    let plain = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: None,
    };
    let anchored = DesktopNotifyTarget::Thread {
        thread_id: "th-1".into(),
        segment_id: Some("plan:p1".into()),
    };
    assert_eq!(
        toast_identity(Some("turn:s1"), Some(&plain)),
        toast_identity(Some("turn:s1"), Some(&anchored))
    );
}
