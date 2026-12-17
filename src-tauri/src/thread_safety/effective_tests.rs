use super::*;
use crate::thread_safety::{Level, Row};

const NOW: i64 = 1_000_000;

fn row(level: Level, source: Source, expires_at: Option<i64>) -> Row {
    Row {
        level,
        source,
        expires_at,
        device_id: None,
        device_name: None,
        updated_at: 0,
    }
}

fn cache(global: Option<Level>, rows: &[(&str, Row)]) -> Cache {
    Cache {
        global_level: global,
        rows: rows
            .iter()
            .map(|(id, row)| ((*id).to_owned(), row.clone()))
            .collect(),
        ..Cache::default()
    }
}

/// 没有覆盖的对话跟随全局默认：全局为「不进行安全确认」时也算关。
#[test]
fn follows_the_global_default_without_an_override() {
    let off = cache(Some(Level::AutoAllow), &[]);
    assert!(!enabled_in(&off, "t1", NOW));
    let on = cache(Some(Level::Confirm), &[]);
    assert!(enabled_in(&on, "t1", NOW));
    // 还没读到 sidecar 的全局默认：宁严勿宽。
    assert!(enabled_in(&cache(None, &[]), "t1", NOW));
}

#[test]
fn an_override_wins_until_it_expires() {
    let relaxed = row(Level::AutoAllow, Source::Desktop, None);
    let strict = cache(Some(Level::Confirm), &[("t1", relaxed)]);
    assert!(!enabled_in(&strict, "t1", NOW));
    assert!(enabled_in(&strict, "t2", NOW));

    let confirm = row(Level::Confirm, Source::Desktop, None);
    assert!(enabled_in(
        &cache(Some(Level::AutoAllow), &[("t1", confirm)]),
        "t1",
        NOW
    ));

    let expired = row(Level::AutoAllow, Source::Mobile, Some(NOW));
    assert!(enabled_in(
        &cache(Some(Level::Confirm), &[("t1", expired)]),
        "t1",
        NOW
    ));
    let live = row(Level::AutoAllow, Source::Mobile, Some(NOW + 1));
    assert!(!enabled_in(
        &cache(Some(Level::Confirm), &[("t1", live)]),
        "t1",
        NOW
    ));
}

/// 手机放宽档遇到 unrestricted 插件时，这一轮按要确认（发送兜底），下一轮重新判。
#[test]
fn the_send_fallback_is_remembered_for_the_turn() {
    let mobile = row(Level::AutoAllow, Source::Mobile, None);
    assert!(forced_by_fallback(Some(&mobile), Some(true)));
    assert!(!forced_by_fallback(Some(&mobile), Some(false)));
    let desktop = row(Level::AutoAllow, Source::Desktop, None);
    assert!(!forced_by_fallback(Some(&desktop), Some(false)));
    assert!(!forced_by_fallback(None, None));

    let thread = "effective-tests-fallback";
    note_turn(thread, true);
    assert!(turn_forced(thread));
    note_turn(thread, false);
    assert!(!turn_forced(thread));
}
