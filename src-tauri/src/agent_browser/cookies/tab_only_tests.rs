//! 只认开着的标签的平台上的来源转换与「每个对话只带一次」单测。提示状态是进程内全局的、
//! 用例并行跑，所以每个用例用自己独有的 thread id，互不相同；不清空全局状态。

use super::*;
use std::path::PathBuf;

fn tab_required() -> String {
    notes::tagged(notes::CODE_TAB_REQUIRED, notes::NOTE_TAB_REQUIRED)
}

#[test]
fn tab_only_platform_turns_profile_into_tab_required() {
    let profile = CookieSource::Profile {
        data_dir: PathBuf::from("browser_identities").join("work"),
    };
    let source = require_live_tab(profile);
    assert!(matches!(
        source,
        CookieSource::Unavailable {
            code: notes::CODE_TAB_REQUIRED,
            ..
        }
    ));
    let note = source.note().unwrap();
    assert!(note.starts_with("[LOGIN_SOURCE_TAB_REQUIRED] "));
    assert!(!note.contains("browser_identities"));
}

#[test]
fn tab_only_platform_keeps_tab_and_unavailable() {
    let tab = CookieSource::Tab {
        label: "t1".into(),
        profile: None,
    };
    assert_eq!(require_live_tab(tab.clone()), tab);
    let switching = CookieSource::Unavailable {
        code: notes::CODE_SCOPE_SWITCHING,
        note: notes::NOTE_SCOPE_SWITCHING,
    };
    assert_eq!(require_live_tab(switching.clone()), switching);
}

#[test]
fn tab_required_note_goes_once_per_thread() {
    let thread = "tab-only-once";
    assert_eq!(
        once_per_thread(thread, Some(tab_required())),
        Some(tab_required())
    );
    assert_eq!(once_per_thread(thread, Some(tab_required())), None);
    assert_eq!(
        once_per_thread("tab-only-once-other", Some(tab_required())),
        Some(tab_required())
    );
}

#[test]
fn read_without_note_rearms_the_thread() {
    let thread = "tab-only-rearm";
    assert_eq!(
        once_per_thread(thread, Some(tab_required())),
        Some(tab_required())
    );
    assert_eq!(once_per_thread(thread, None), None);
    assert_eq!(
        once_per_thread(thread, Some(tab_required())),
        Some(tab_required())
    );
}

#[test]
fn other_notes_always_pass_through() {
    let thread = "tab-only-other-notes";
    let failed = notes::tagged(notes::CODE_SOURCE_FAILED, notes::NOTE_SOURCE_FAILED);
    assert_eq!(
        once_per_thread(thread, Some(failed.clone())),
        Some(failed.clone())
    );
    assert_eq!(once_per_thread(thread, Some(failed.clone())), Some(failed));
    assert_eq!(
        once_per_thread(thread, Some(tab_required())),
        Some(tab_required())
    );
}
