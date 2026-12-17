//! 重置当前账号族：精确方法名、图形版一律不接、run 的确认在碰宿主之前核对、确认短语比对。
//! 宿主角色是一次性的（`OnceLock`），测试里不切换：`precheck` 直接传角色。

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

#[test]
fn method_literals_are_pinned() {
    // tui `protocol/account_data.rs` 逐字照抄。
    assert_eq!(
        METHODS,
        ["account.reset_data.preview", "account.reset_data.run"]
    );
    assert_eq!(caps::RESET_DATA, "account.reset_data");
}

#[test]
fn own_methods_route_here_and_nowhere_earlier() {
    for method in METHODS {
        assert!(handles(method), "{method}");
        assert!(
            !crate::tui_bridge::account_dispatch::handles(method),
            "{method}"
        );
        assert!(!crate::tui_bridge::manage::handles(method), "{method}");
        assert!(
            !crate::tui_bridge::data_recovery::handles(method),
            "{method}"
        );
    }
    for method in [
        "account.reset_data",
        "account.reset_data.apply",
        "account.switch",
    ] {
        assert!(!handles(method), "{method}");
    }
}

#[test]
fn gui_host_rejects_every_method() {
    for method in METHODS {
        for params in [json!({}), json!({"confirm": true})] {
            let error = precheck(method, &params, false).expect_err(method);
            assert_eq!(error.code, codes::UNSUPPORTED, "{method}");
        }
    }
}

#[test]
fn run_needs_confirm_before_touching_the_host() {
    for params in [
        json!({"plan_hash": "h", "confirm_phrase": "alice"}),
        json!({"plan_hash": "h", "confirm_phrase": "alice", "confirm": false}),
    ] {
        let error = precheck(methods::RESET_RUN, &params, true).expect_err("run");
        assert_eq!(error.code, manage_codes::MANAGE_CONFIRM_REQUIRED);
    }
    assert!(precheck(methods::RESET_RUN, &json!({"confirm": true}), true).is_ok());
    assert!(precheck(methods::RESET_PREVIEW, &json!({}), true).is_ok());
}

#[test]
fn confirm_phrase_must_match_after_trimming() {
    assert!(check_phrase("alice", "alice").is_ok());
    assert!(check_phrase("  alice\n", "alice").is_ok());
    for typed in ["", "Alice", "alic", "alice bob"] {
        let error = check_phrase(typed, "alice").expect_err(typed);
        assert_eq!(error.code, reset_codes::RESET_CONFIRM_REJECTED, "{typed}");
    }
}

#[test]
fn gui_host_does_not_list_the_capability() {
    // 单测进程一般不标记纯终端宿主（按图形版处理）；标了就该列。
    let expected = crate::host::role::is_terminal_host().then_some("account.reset_data");
    assert_eq!(capability(), expected);
}
