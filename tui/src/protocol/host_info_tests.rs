use super::*;
use crate::protocol::focus::Availability;
use serde_json::json;

fn hello(capabilities: Value) -> Value {
    json!({"host": {"capabilities": capabilities}})
}

fn full_focus() -> FocusCaps {
    let on = Availability {
        available: true,
        reason: None,
    };
    FocusCaps {
        terminals: true,
        screens: on.clone(),
        windows: on,
        picker_window: true,
        visual: true,
        ..FocusCaps::default()
    }
}

/// 字面值钉死：宿主 `tui_bridge` 逐字照抄这几个串，两边各有一条同样的单测。
#[test]
fn capability_literals_are_pinned() {
    assert_eq!(FOCUS_TERMINAL, "focus.terminal");
    assert_eq!(FOCUS_SCREEN, "focus.screen");
    assert_eq!(FOCUS_WINDOW, "focus.window");
    assert_eq!(PLUGIN_OAUTH, "plugin.oauth");
    assert_eq!(MCP_OAUTH, "mcp.oauth");
    assert_eq!(FORGE_OAUTH, "forge.oauth");
    assert_eq!(CLI_LOGIN, "cli.login");
    assert_eq!(OAUTH_MANUAL_PASTE, "oauth.manual_paste");
    assert_eq!(AUTH_CHANGE_PASSWORD, "auth.change_password");
    assert_eq!(QUESTION_SECRET_INPUT, "question.secret_input");
    assert_eq!(FORGE_TOKEN, "forge.token");
    assert_eq!(THREADS_MESSAGES_BEFORE, "threads.messages.before");
    assert_eq!(UI_LOCALE_SET, "ui_locale.set");
    assert_eq!(QUESTION_UNSUPPORTED_MARKER, "question.unsupported_marker");
    assert_eq!(QUESTION_CONFIRM, "question.confirm");
    assert_eq!(
        QUESTION_CONFIRM_TASK_DISPATCH,
        "question.confirm.task_dispatch"
    );
    assert_eq!(QUESTION_CONFIRM_TASK_ACTION, "question.confirm.task_action");
    assert_eq!(QUESTION_CONFIRM_SHARE, "question.confirm.share");
    assert_eq!(COLLAB_COLLEAGUES, "collab.colleagues");
    assert_eq!(COLLAB_INBOX, "collab.inbox");
}

/// t1b / t1f 的新能力：旧宿主（不报清单或清单里没有）一律当没有，不亮入口。
#[test]
fn account_and_confirm_capabilities_need_an_explicit_listing() {
    let old = HostInfo::parse(&json!({}));
    let listed_old = HostInfo::parse(&hello(json!([PLUGIN_OAUTH])));
    for cap in [
        AUTH_CHANGE_PASSWORD,
        QUESTION_SECRET_INPUT,
        FORGE_TOKEN,
        THREADS_MESSAGES_BEFORE,
        UI_LOCALE_SET,
        QUESTION_UNSUPPORTED_MARKER,
        QUESTION_CONFIRM,
        QUESTION_CONFIRM_SHARE,
        COLLAB_COLLEAGUES,
        COLLAB_INBOX,
    ] {
        assert!(!old.has(cap), "{cap}");
        assert!(!listed_old.has(cap), "{cap}");
    }
}

/// 桥 1.3.0 的老宿主不报能力清单：授权入口一律不显示，专注照旧当成都有。
#[test]
fn old_host_without_a_list_shows_no_oauth_entry() {
    let old = HostInfo::parse(&json!({}));
    for oauth in LISTED_ONLY {
        assert!(!old.has(oauth), "{oauth}");
    }
    let new = HostInfo::parse(&hello(json!(LISTED_ONLY)));
    for oauth in LISTED_ONLY {
        assert!(new.has(oauth), "{oauth}");
    }
    // 斜杠菜单据此把需授权的条目灰掉，不给入口。
    let item = json!({"id": "mail", "needs_oauth": true});
    let caps = json!({"groups": [{"kind": "plugin", "items": [item]}]});
    let items = crate::slash::parse_capabilities(&caps, &old);
    assert!(items[0].note_muted);
    assert!(!items[0].auth_entry);
}

#[test]
fn missing_list_means_everything_but_empty_list_means_nothing() {
    let old = HostInfo::parse(&json!({}));
    assert!(old.has(FOCUS_TERMINAL));
    assert!(old.has(FOCUS_SCREEN));
    let empty = HostInfo::parse(&hello(json!([])));
    assert!(!empty.has(PLUGIN_OAUTH));
    assert!(!empty.has(FOCUS_TERMINAL));
    // 不认识的值和非字符串项都忽略。
    let listed = HostInfo::parse(&hello(json!([FOCUS_TERMINAL, "future.thing", 3])));
    assert!(listed.has(FOCUS_TERMINAL));
    assert!(!listed.has(FOCUS_WINDOW));
}

#[test]
fn old_host_keeps_focus_caps_untouched() {
    let caps = HostInfo::parse(&json!({})).restrict_focus(Some(full_focus()));
    assert_eq!(caps, Some(full_focus()));
    assert_eq!(HostInfo::default().restrict_focus(None), None);
}

#[test]
fn terminal_only_host_hides_screens_and_windows() {
    let info = HostInfo::parse(&hello(json!([FOCUS_TERMINAL])));
    let caps = info.restrict_focus(Some(full_focus())).expect("有专注");
    assert!(caps.terminals);
    assert!(!caps.visual);
    assert!(!caps.screens.available);
    assert!(!caps.windows.available);
    assert_eq!(caps.visual_reason(), Some(REASON_HOST_UNSUPPORTED));
    assert!(caps.supported());
}

#[test]
fn host_without_any_focus_capability_is_unsupported() {
    let info = HostInfo::parse(&hello(json!([PLUGIN_OAUTH])));
    let caps = info.restrict_focus(Some(full_focus())).expect("有专注");
    assert!(!caps.supported());
}

#[test]
fn one_visual_kind_keeps_visual_on() {
    let info = HostInfo::parse(&hello(json!([FOCUS_SCREEN])));
    let caps = info.restrict_focus(Some(full_focus())).expect("有专注");
    assert!(caps.visual);
    assert!(caps.screens.available);
    assert!(!caps.windows.available);
    assert!(!caps.terminals);
}

#[test]
fn update_state_comes_from_hello() {
    let info = HostInfo::parse(&json!({"update": {"channel": "unavailable"}}));
    assert!(info.update_unavailable);
    assert!(!info.update_check_failed);
    let info = HostInfo::parse(&json!({"update": {"check_failed": true}}));
    assert!(!info.update_unavailable);
    assert!(info.update_check_failed);
}

/// 只读设置与诊断的能力串与宿主 `protocol_settings.rs` 逐字一致；老宿主（不报清单）一律当没有。
#[test]
fn settings_capabilities_need_an_explicit_listing() {
    assert_eq!(DIAG_LAST_EXIT, "diag.last_exit");
    assert_eq!(DIAG_LOG_BUNDLE, "diag.log_bundle");
    assert_eq!(SETTINGS_SAFETY, "settings.safety");
    let old = HostInfo::parse(&json!({}));
    assert!(!old.lists(DIAG_LAST_EXIT));
    assert!(old.has(DIAG_LAST_EXIT));
    let listed = HostInfo::parse(&hello(json!([DIAG_LAST_EXIT])));
    assert!(listed.lists(DIAG_LAST_EXIT));
    assert!(!listed.lists(SETTINGS_SAFETY));
}

/// 终端改设置的字面值：宿主 `tui_bridge/settings_write/mod_tests.rs` 有同样一条；老宿主一律只读。
#[test]
fn settings_write_capabilities_are_pinned_and_listed_only() {
    assert_eq!(SETTINGS_WRITE, "settings.write");
    assert_eq!(SETTINGS_WRITE_RUNTIME, "settings.write.runtime");
    assert_eq!(
        SETTINGS_WRITE_PROMPT_SUPPLEMENT,
        "settings.write.prompt_supplement"
    );
    assert_eq!(SETTINGS_WRITE_SAFETY, "settings.write.safety");
    assert_eq!(SETTINGS_WRITE_WEB_RESEARCH, "settings.write.web_research");
    assert_eq!(SETTINGS_WRITE_SUBAGENT_WS, "settings.write.subagent_ws");
    assert_eq!(SETTINGS_WRITE_MODELS, "settings.write.models");
    let old = HostInfo::parse(&json!({}));
    assert!(!old.lists(SETTINGS_WRITE_RUNTIME));
    let listed = HostInfo::parse(&hello(json!([SETTINGS_WRITE, SETTINGS_WRITE_RUNTIME])));
    assert!(listed.lists(SETTINGS_WRITE_RUNTIME));
    assert!(!listed.lists(SETTINGS_WRITE_PROMPT_SUPPLEMENT));
}

#[test]
fn runtime_caps_keep_the_fixed_order_and_skip_missing_fields() {
    let snapshot = json!({
        "browser_user_session": "unavailable",
        "screen_capture": "no_display",
        "desktop_notify": 3,
        "future_field": "available",
    });
    assert_eq!(
        parse_runtime_caps(&snapshot),
        Some(vec![
            (CAP_SCREEN_CAPTURE, "no_display".to_owned()),
            (CAP_BROWSER_USER_SESSION, "unavailable".to_owned()),
        ])
    );
    assert_eq!(parse_runtime_caps(&json!({})), None);
    assert_eq!(parse_runtime_caps(&Value::Null), None);
}

/// 能力管理面的字面值：宿主 `tui_bridge/manage/mod_tests.rs` 有同样一条。
#[test]
fn manage_capability_literals_are_pinned() {
    assert_eq!(MANAGE_LIST, "manage.list");
    assert_eq!(SKILL_MANAGE, "skill.manage");
    assert_eq!(MCP_MANAGE, "mcp.manage");
    assert_eq!(MCP_CONFIG, "mcp.config");
    assert_eq!(CLI_MANAGE, "cli.manage");
    assert_eq!(CLI_LOGIN_SETUP, "cli.login.setup");
}

/// 老宿主不报清单时管理入口不出现（当成有会一调就是 UNKNOWN_METHOD）。
#[test]
fn old_host_has_no_manage_entry() {
    let old = HostInfo::parse(&json!({}));
    let manage = [
        MANAGE_LIST,
        SKILL_MANAGE,
        MCP_MANAGE,
        MCP_CONFIG,
        CLI_MANAGE,
        CLI_LOGIN_SETUP,
    ];
    for capability in manage {
        assert!(!old.has(capability), "{capability}");
    }
}

/// 管理类能力（方案 C t1e）：字面值同宿主 `tui_bridge/protocol_sync.rs`；老宿主不报清单就当没有。
#[test]
fn sync_capability_literals_are_pinned_and_listed_only() {
    assert_eq!(ISSUE_SYNC_MANAGE, "issue_sync.manage");
    assert_eq!(INTAKE_MANAGE, "intake.manage");
    assert_eq!(SECRET_ENV_GROUPS, "secret_env.groups");
    assert_eq!(SCHEDULES_MANAGE, "schedules.manage");
    let old = HostInfo::parse(&json!({}));
    for capability in [
        ISSUE_SYNC_MANAGE,
        INTAKE_MANAGE,
        SECRET_ENV_GROUPS,
        SCHEDULES_MANAGE,
    ] {
        assert!(!old.has(capability), "{capability}");
    }
}

/// 支10a 的能力串：宿主 `tui_bridge/host_caps_tests.rs` 钉着同样的字面值；老宿主不报清单就当没有。
#[test]
fn git_and_subagent_capability_literals_are_pinned_and_listed_only() {
    assert_eq!(GIT_WRITE, "git.write");
    assert_eq!(GIT_MERGE, "git.merge");
    assert_eq!(GIT_WORKTREE, "git.worktree");
    assert_eq!(SUBAGENT_BRANCHES, "subagent.branches");
    assert_eq!(SUBAGENT_REPORT_SAVE, "subagent.report_save");
    let old = HostInfo::parse(&json!({}));
    let listed = HostInfo::parse(&hello(json!([GIT_WRITE])));
    for capability in [
        GIT_MERGE,
        GIT_WORKTREE,
        SUBAGENT_BRANCHES,
        SUBAGENT_REPORT_SAVE,
    ] {
        assert!(!old.lists(capability), "{capability}");
        assert!(!listed.lists(capability), "{capability}");
    }
    assert!(listed.lists(GIT_WRITE));
}

/// 任务、问题表与派发白名单（支 7b）：字面值同宿主 `tui_bridge/protocol_issues.rs`（宿主
/// `host_caps_tests.rs` 有同样一条）；老宿主不报清单就当没有。
#[test]
fn issues_capability_literals_are_pinned_and_listed_only() {
    assert_eq!(ISSUES_MANAGE, "issues.manage");
    assert_eq!(QUESTIONS_MANAGE, "questions.manage");
    assert_eq!(DISPATCH_ALLOWLIST, "dispatch.allowlist");
    let old = HostInfo::parse(&json!({}));
    for capability in [ISSUES_MANAGE, QUESTIONS_MANAGE, DISPATCH_ALLOWLIST] {
        assert!(!old.has(capability), "{capability}");
    }
}

/// 支5b 的能力串：宿主 `tui_bridge/host_caps_tests.rs`、`data_recovery_tests.rs`、`reset_data_tests.rs`
/// 钉着同样的字面值；老宿主不报清单就当没有。
#[test]
fn account_data_capability_literals_are_pinned_and_listed_only() {
    assert_eq!(DATA_RECOVERY, "data.recovery");
    assert_eq!(ACCOUNT_RESET_DATA, "account.reset_data");
    let old = HostInfo::parse(&json!({}));
    let gui = HostInfo::parse(&hello(json!([DATA_RECOVERY])));
    for capability in [DATA_RECOVERY, ACCOUNT_RESET_DATA] {
        assert!(!old.lists(capability), "{capability}");
    }
    assert!(gui.lists(DATA_RECOVERY));
    assert!(!gui.lists(ACCOUNT_RESET_DATA), "图形版宿主不列重置");
}
