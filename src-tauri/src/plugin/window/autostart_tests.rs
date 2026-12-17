//! 常驻随启动的纯判定：每个条件单独一个用例（用户 11-14 定的条件，见 `autostart.rs` 头注释）。

use super::super::main_window::is_main_window;
use super::*;

fn window(open_on_startup: bool) -> PluginWindowContribution {
    serde_json::from_value(serde_json::json!({
        "id": "float",
        "title": "t",
        "workspace": "main",
        "size": { "width": 200, "height": 200 },
        "open_on_startup": open_on_startup
    }))
    .unwrap()
}

/// 全部条件都满足的事实；各用例只改一项。
fn all_hold() -> AutostartFacts {
    AutostartFacts {
        resident: true,
        main_window: true,
        enabled: true,
        window_granted: true,
        closed_by_user: false,
    }
}

#[test]
fn opens_a_resident_main_window_when_every_condition_holds() {
    assert!(should_open(&window(false), all_hold()));
}

#[test]
fn open_on_startup_is_no_longer_read() {
    assert!(should_open(&window(true), all_hold()));
    assert!(!should_open(
        &window(true),
        AutostartFacts {
            resident: false,
            ..all_hold()
        }
    ));
}

#[test]
fn manual_plugins_do_not_open() {
    let facts = AutostartFacts {
        resident: false,
        ..all_hold()
    };
    assert!(!should_open(&window(false), facts));
}

#[test]
fn non_main_windows_do_not_open() {
    let facts = AutostartFacts {
        main_window: false,
        ..all_hold()
    };
    assert!(!should_open(&window(false), facts));
}

#[test]
fn disabled_plugins_do_not_open() {
    let facts = AutostartFacts {
        enabled: false,
        ..all_hold()
    };
    assert!(!should_open(&window(false), facts));
}

#[test]
fn windows_without_ui_window_grant_do_not_open() {
    let facts = AutostartFacts {
        window_granted: false,
        ..all_hold()
    };
    assert!(!should_open(&window(false), facts));
}

#[test]
fn windows_closed_by_the_user_do_not_reopen_this_run() {
    let facts = AutostartFacts {
        closed_by_user: true,
        ..all_hold()
    };
    assert!(!should_open(&window(false), facts));
}

#[test]
fn only_the_main_window_of_a_resident_plugin_qualifies() {
    let main = window(false);
    let mut secondary = window(false);
    secondary.id = "extra".to_string();
    let windows = vec![main, secondary];
    assert!(is_main_window(&windows, &windows[0]));
    assert!(!is_main_window(&windows, &windows[1]));
}

#[test]
fn web_any_windows_never_autostart() {
    let mut web_any = window(true);
    web_any.chrome = crate::plugin::manifest::PluginWindowChrome::System;
    web_any.content = Some(
        serde_json::from_value(serde_json::json!({
            "kind": "web_any",
            "url": "https://news.example.org/"
        }))
        .unwrap(),
    );
    assert!(!should_open(&web_any, all_hold()));
    let mut allowlist = web_any.clone();
    allowlist.content = Some(
        serde_json::from_value(serde_json::json!({
            "kind": "web_allowlist",
            "url": "https://docs.example.com/",
            "allowed_origins": ["https://docs.example.com"]
        }))
        .unwrap(),
    );
    assert!(should_open(&allowlist, all_hold()));
}

#[test]
fn each_scope_runs_once_and_a_new_scope_runs_again() {
    assert!(claim_scope("user-a-test", 1));
    assert!(!claim_scope("user-a-test", 1));
    assert!(claim_scope("user-b-test", 2));
    assert!(claim_scope("user-a-test", 3));
}

#[test]
fn signing_out_forgets_ran_scopes_but_keeps_user_closed_windows() {
    let mut local = AutostartState::default();
    local.ran_scopes.insert(scope_key("user-e-test", 1));
    local.user_closed.insert((
        "user-e-test".to_string(),
        "p".to_string(),
        "float".to_string(),
    ));
    local.forget_scopes();
    assert!(local.ran_scopes.insert(scope_key("user-e-test", 1)));
    assert_eq!(local.user_closed.len(), 1);
}

#[test]
fn user_closed_windows_are_remembered_per_account() {
    state().user_closed.insert((
        "user-c-test".to_string(),
        "p".to_string(),
        "float".to_string(),
    ));
    assert!(closed_by_user("user-c-test", "p", "float"));
    assert!(!closed_by_user("user-d-test", "p", "float"));
}

#[test]
fn autostart_never_steals_focus() {
    const { assert!(!AUTOSTART_TAKES_FOCUS) };
}
