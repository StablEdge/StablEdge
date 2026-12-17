//! git 族分派：前缀归属、确认在碰宿主之前核对、能力串字面值、占用拦截附 `units`、参数解析。

use serde_json::json;

use super::*;
use crate::git_ops::switch::SwitchBranchRequest;
use crate::tui_bridge::protocol::codes as bridge_codes;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

const ALL_METHODS: [&str; 30] = [
    methods::ROOTS,
    methods::STATUS,
    methods::FILE_BASELINE,
    methods::ENSURE_REPO,
    methods::BRANCHES,
    methods::SWITCH,
    methods::STASH_RESTORE,
    methods::STASH_DROP,
    methods::FETCH,
    methods::PULL,
    methods::COMMIT,
    methods::CANCEL,
    methods::PUSH,
    methods::PUSH_ALL,
    methods::IDENTITY_GET,
    methods::IDENTITY_SET,
    methods::SUGGEST,
    methods::ASSIST_CONTEXT,
    methods::REMOTE_ADD,
    methods::PUSH_URL_ADD,
    methods::PUSH_URL_REMOVE,
    methods::MERGE,
    methods::MERGE_ABORT,
    methods::MARK_RESOLVED,
    methods::ACTIVITY,
    methods::WORKTREE_LIST,
    methods::WORKTREE_OPEN,
    methods::WORKTREE_CLOSE,
    methods::WORKTREE_BIND,
    methods::WORKTREE_UNBIND,
];

#[test]
fn git_methods_route_here_and_nowhere_else() {
    for method in ALL_METHODS {
        assert!(handles(method), "{method}");
        // routes.rs 里排在前面的族都不认 `git.*`，所以链尾挂这一族不会被截走。
        assert!(
            !crate::tui_bridge::threads_manage::handles(method),
            "{method}"
        );
        assert!(!crate::tui_bridge::oauth::handles(method), "{method}");
        assert!(!crate::tui_bridge::settings::handles(method), "{method}");
        assert!(!crate::tui_bridge::manage::handles(method), "{method}");
        assert!(!crate::tui_bridge::confirm::handles(method), "{method}");
        assert!(
            !crate::tui_bridge::account_dispatch::handles(method),
            "{method}"
        );
    }
}

#[test]
fn unrelated_methods_are_not_claimed() {
    for method in [
        "gitx.status",
        "forge.oauth.start",
        "forge.account.add",
        "threads.list",
    ] {
        assert!(!handles(method), "{method}");
    }
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
    assert_eq!(capabilities(), ["git.write", "git.merge", "git.worktree"]);
    assert_eq!(events::REPO_CHANGED, "git.repo_changed");
}

#[test]
fn destructive_methods_need_confirm_before_touching_the_host() {
    // `precheck` 是纯函数、不碰宿主状态：没带 confirm 时 dispatch 在取 AppState 之前就回错。
    for method in CONFIRM_METHODS {
        for params in [
            json!({"root": "/r"}),
            json!({"root": "/r", "confirm": false}),
        ] {
            let error = precheck(method, &params).expect_err(method);
            assert_eq!(
                error.code,
                manage_codes::MANAGE_CONFIRM_REQUIRED,
                "{method}"
            );
        }
        assert!(
            precheck(method, &json!({"confirm": true})).is_ok(),
            "{method}"
        );
    }
    // `confirmed`（占用确认）不是 `confirm`：只带它不算二次确认。
    assert!(precheck(methods::MERGE, &json!({"confirmed": true})).is_err());
    for method in [
        methods::STATUS,
        methods::COMMIT,
        methods::PUSH,
        methods::SWITCH,
    ] {
        assert!(precheck(method, &json!({})).is_ok(), "{method}");
    }
}

#[test]
fn workspace_active_error_carries_units() {
    let units = json!([{
        "kind": "conversation",
        "threadId": "t1",
        "scopeId": null,
        "execRoot": "/r",
    }]);
    let error = with_units(
        SerializableError::new(WORKSPACE_ACTIVE, "busy"),
        units.clone(),
    );
    assert_eq!(error.code, WORKSPACE_ACTIVE);
    assert_eq!(error.message, "busy");
    let line = crate::tui_bridge::protocol::reply_line(1, &Err(error));
    let parsed: Value = serde_json::from_str(&line).expect("json");
    assert_eq!(parsed["error"][fields::UNITS], units);
    assert_eq!(parsed["error"]["code"], WORKSPACE_ACTIVE);
}

#[test]
fn unresolved_root_is_a_bridge_code_with_a_key() {
    let error = root_unresolved();
    assert_eq!(error.code, codes::GIT_ROOT_UNRESOLVED);
    assert!(error.code.starts_with("TUI_BRIDGE_"));
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::ROOT_UNRESOLVED)
    );
}

#[test]
fn request_bodies_use_the_gui_field_names() {
    let params = json!({
        "root": "/r",
        "request": {"branch": "dev", "create": false, "track": null, "dirtyStrategy": "carry"},
    });
    let request: SwitchBranchRequest = parsed(&params, fields::REQUEST).expect("parsed");
    assert_eq!(request.branch, "dev");
    let error = parsed::<SwitchBranchRequest>(&json!({"request": {"branch": 1}}), fields::REQUEST)
        .expect_err("bad body");
    assert_eq!(error.code, bridge_codes::BAD_REQUEST);
    let missing = parsed::<SwitchBranchRequest>(&json!({}), fields::REQUEST).expect_err("missing");
    assert_eq!(missing.code, bridge_codes::BAD_REQUEST);
    let none: Option<SwitchBranchRequest> =
        parsed_opt(&json!({"request": null}), fields::REQUEST).expect("null is none");
    assert!(none.is_none());
}

#[test]
fn confirmed_and_flags_default_to_false() {
    assert!(!confirmed(&json!({})));
    assert!(!confirmed(&json!({"confirmed": "yes"})));
    assert!(confirmed(&json!({"confirmed": true})));
    assert!(!flag(&json!({}), fields::FORCE));
    assert!(flag(&json!({"force": true}), fields::FORCE));
}
