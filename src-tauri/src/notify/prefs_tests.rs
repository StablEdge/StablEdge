use std::collections::HashMap;

use super::*;

fn read_from(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect();
    move |key| map.get(key).cloned()
}

#[test]
fn missing_or_bad_values_fall_back_to_defaults() {
    let prefs = parse(read_from(&[
        (keys::ENABLED, "yes"),
        (keys::PREVIEW, "partial"),
        (keys::DND_SCHEDULE, "{broken"),
        (keys::DND_UNTIL, "soon"),
    ]));
    assert_eq!(prefs, NotifyPrefs::default());
}

#[test]
fn reads_switches_preview_and_sound() {
    let prefs = parse(read_from(&[
        (keys::ENABLED, "false"),
        ("notify.cat.todo", "false"),
        ("notify.cat.message", "true"),
        (keys::PREVIEW, "none"),
        (keys::SOUND, "false"),
        (keys::DND_UNTIL, "1700000000000"),
    ]));
    assert!(!prefs.enabled);
    assert_eq!(prefs.muted, vec![NotifyTopic::Todo]);
    assert_eq!(prefs.preview, Preview::Hidden);
    assert!(!prefs.sound);
    assert_eq!(prefs.dnd_until_ms, Some(1_700_000_000_000));
    let source = parse(read_from(&[(keys::PREVIEW, "source")]));
    assert_eq!(source.preview, Preview::Source);
}

#[test]
fn schedule_parses_only_when_enabled_and_well_formed() {
    let on = parse(read_from(&[(
        keys::DND_SCHEDULE,
        r#"{"enabled":true,"start":"22:00","end":"08:00"}"#,
    )]));
    assert_eq!(
        on.dnd_window,
        Some(DndWindow {
            start: 22 * 60,
            end: 8 * 60
        })
    );
    for raw in [
        r#"{"enabled":false,"start":"22:00","end":"08:00"}"#,
        r#"{"enabled":true,"start":"24:00","end":"08:00"}"#,
        r#"{"enabled":true,"start":"22:60","end":"08:00"}"#,
    ] {
        assert_eq!(
            parse(read_from(&[(keys::DND_SCHEDULE, raw)])).dnd_window,
            None
        );
    }
}

#[test]
fn window_wraps_midnight_and_equal_bounds_never_match() {
    let night = DndWindow {
        start: 22 * 60,
        end: 8 * 60,
    };
    assert!(night.contains(23 * 60));
    assert!(night.contains(0));
    assert!(!night.contains(8 * 60));
    assert!(!night.contains(12 * 60));
    let day = DndWindow {
        start: 9 * 60,
        end: 17 * 60,
    };
    assert!(day.contains(9 * 60));
    assert!(!day.contains(17 * 60));
    let empty = DndWindow { start: 60, end: 60 };
    assert!(!empty.contains(60));
}

#[test]
fn dnd_is_active_until_the_pause_ends_or_inside_the_window() {
    let mut prefs = NotifyPrefs {
        dnd_until_ms: Some(1_000),
        ..NotifyPrefs::default()
    };
    assert!(prefs.dnd_active(999, 12 * 60));
    assert!(!prefs.dnd_active(1_000, 12 * 60));
    prefs.dnd_window = Some(DndWindow {
        start: 22 * 60,
        end: 8 * 60,
    });
    assert!(prefs.dnd_active(2_000, 23 * 60));
    assert!(!prefs.dnd_active(2_000, 12 * 60));
}
