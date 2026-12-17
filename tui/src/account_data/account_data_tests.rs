use super::recover::Stage;
use super::*;
use crate::protocol::account_data::{fields, methods};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use serde_json::json;

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

const OLD_ROOT: &str = "D:\\data\\tenants\\t1\\users\\old";

fn called(action: Action) -> Call {
    match action {
        Action::Call(call) => call,
        _ => panic!("应发出调用"),
    }
}

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

fn remote(code: &str) -> RemoteError {
    RemoteError {
        code: code.to_owned(),
        message: "boom".to_owned(),
        ..RemoteError::default()
    }
}

fn sources() -> Value {
    json!([
        {"root": OLD_ROOT, "ownerUsername": "alice", "conversationCount": 3, "skillCount": 1, "taskCount": 2, "schemaTooNew": false},
        {"root": "D:\\newer", "ownerUsername": null, "backendUserId": "u-9", "conversationCount": 0, "skillCount": 0, "taskCount": 0, "schemaTooNew": true},
    ])
}

fn session(state: &str) -> Value {
    json!({"sessionId": "s1", "planHash": "abcdef0123456789", "state": state, "checkpoints": [
        {"domain": "conversations", "completed": true, "counter": {"imported": 3, "updated": 0, "skipped": 1, "conflicted": 0, "failed": 0}, "error": null},
        {"domain": "skills", "completed": false, "counter": {"imported": 0, "updated": 0, "skipped": 0, "conflicted": 0, "failed": 1}, "error": "disk full"},
    ]})
}

fn listed() -> RecoverPanel {
    let mut panel = RecoverPanel::default();
    assert_eq!(panel.reload().method, methods::RECOVERY_SCAN);
    assert!(matches!(
        panel.accept(methods::RECOVERY_SCAN, &sources()),
        After::Nothing
    ));
    panel
}

/// 走到计划页：第一个来源、关掉对话那一项。
fn planned() -> RecoverPanel {
    let mut panel = listed();
    panel.key(KeyCode::Enter);
    assert!(matches!(panel.stage, Stage::Options(0)));
    panel.key(KeyCode::Char(' '));
    let inspect = called(panel.key(KeyCode::Enter));
    assert_eq!(inspect.method, methods::RECOVERY_INSPECT);
    assert_eq!(inspect.params[fields::ID], OLD_ROOT);
    assert_eq!(
        inspect.params[fields::OPTIONS],
        json!({"conversations": false, "skills": true, "tasks": true, "comprehensive": true})
    );
    panel.accept(methods::RECOVERY_INSPECT, &session("inspect"));
    assert!(matches!(panel.stage, Stage::Plan(0, _)));
    panel
}

#[test]
fn commands_follow_listed_capabilities() {
    assert_eq!(flags(&HostInfo::parse(&json!({}))), [false, false]);
    assert_eq!(flags(&host(json!([DATA_RECOVERY]))), [true, false]);
    assert_eq!(
        flags(&host(json!([DATA_RECOVERY, ACCOUNT_RESET_DATA]))),
        [true, true]
    );
    assert_eq!(command_visible("git"), None);
    assert_eq!(GROUP.commands.len(), 2);
}

#[test]
fn sources_list_owner_and_refuse_newer_schema() {
    let mut panel = listed();
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows.len(), 2);
    assert!(view.rows[0].left.contains("alice"));
    assert!(
        view.rows[1].left.contains("u-9"),
        "没有登录名时显示后端账号 ID"
    );
    panel.key(KeyCode::Down);
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    assert!(matches!(panel.stage, Stage::Sources), "源库更新的不能合并");
    assert!(panel.error.is_some());
}

#[test]
fn merge_needs_a_second_confirm_then_approves_and_applies() {
    let mut panel = planned();
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    assert!(!panel.view(THEME.glyphs()).footer.is_empty(), "第一下只问");
    let approve = called(panel.key(KeyCode::Enter));
    assert_eq!(approve.method, methods::RECOVERY_APPROVE);
    assert_eq!(approve.params[fields::ID], "s1");
    assert_eq!(approve.params[fields::PLAN_HASH], "abcdef0123456789");
    assert!(approve.params.get(fields::CONFIRM).is_none());
    let After::Call(apply) = panel.accept(methods::RECOVERY_APPROVE, &session("approved")) else {
        panic!("批准完接着执行");
    };
    assert_eq!(apply.method, methods::RECOVERY_APPLY);
    assert_eq!(apply.params[fields::CONFIRM], true);
    assert!(matches!(
        panel.accept(methods::RECOVERY_APPLY, &session("completed")),
        After::Notice(_)
    ));
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows.len(), 2, "每个域一行");
    assert_eq!(view.rows[1].tone, crate::theme::Tone::Danger);
    assert!(matches!(panel.key(KeyCode::Esc), Action::Close));
}

#[test]
fn cancelled_confirm_sends_nothing() {
    let mut panel = planned();
    panel.key(KeyCode::Enter);
    assert!(matches!(panel.key(KeyCode::Char('n')), Action::Stay));
    assert!(!panel.confirming);
    assert!(panel.view(THEME.glyphs()).footer.is_empty());
}

#[test]
fn failed_apply_resumes_and_stale_plan_goes_back_to_options() {
    let mut panel = planned();
    panel.key(KeyCode::Enter);
    panel.key(KeyCode::Enter);
    panel.accept(methods::RECOVERY_APPROVE, &session("approved"));
    assert!(panel
        .fail(&remote("DATA_RECOVERY_SESSION_FAILED"))
        .is_none());
    assert!(panel.error.is_some());
    panel.key(KeyCode::Enter);
    let resume = called(panel.key(KeyCode::Enter));
    assert_eq!(resume.method, methods::RECOVERY_APPLY, "批准过就只续跑");
    panel.fail(&remote(
        crate::protocol::account_data::codes::RECOVERY_PLAN_STALE,
    ));
    assert!(matches!(panel.stage, Stage::Options(0)));
}

#[test]
fn empty_scope_is_refused_and_esc_walks_back() {
    let mut panel = listed();
    panel.key(KeyCode::Enter);
    for _ in 0..fields::OPTION_FIELDS.len() {
        panel.key(KeyCode::Char(' '));
        panel.key(KeyCode::Down);
    }
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    assert!(panel.error.is_some());
    assert!(matches!(panel.key(KeyCode::Esc), Action::Stay));
    assert!(matches!(panel.stage, Stage::Sources));
    assert!(matches!(panel.key(KeyCode::Esc), Action::Close));
}

fn previewed() -> ResetPanel {
    let mut panel = ResetPanel::default();
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    assert!(panel.form.is_none(), "没有计划时不开输入框");
    assert_eq!(panel.reload().method, methods::RESET_PREVIEW);
    panel.accept(
        methods::RESET_PREVIEW,
        &json!({"confirm_phrase": "alice", "plan": {
            "planHash": "h1",
            "deleteDomains": [
                {"domainId": "user.db", "location": "D:\\u\\user.db", "present": true},
                {"domainId": "cache", "location": "D:\\u\\cache", "present": false},
            ],
            "preservedExternal": [{"domainId": "workspace_files", "paths": [], "availability": "available"}],
            "keyringItemsToClear": 2,
        }}),
    );
    panel
}

fn type_text(panel: &mut ResetPanel, text: &str) -> Action {
    for c in text.chars() {
        panel.key(KeyCode::Char(c));
    }
    panel.key(KeyCode::Enter)
}

#[test]
fn reset_needs_the_exact_phrase() {
    let mut panel = previewed();
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows.iter().filter(|row| !row.heading).count(), 4);
    panel.key(KeyCode::Enter);
    assert!(matches!(type_text(&mut panel, "bob"), Action::Stay));
    assert!(panel.error.is_some(), "短语不一致不发");
    panel.key(KeyCode::Enter);
    let run = called(type_text(&mut panel, " alice "));
    assert_eq!(run.method, methods::RESET_RUN);
    assert_eq!(run.params[fields::CONFIRM_PHRASE], "alice");
    assert_eq!(run.params[fields::PLAN_HASH], "h1");
    assert_eq!(run.params[fields::CONFIRM], true);
    let report = json!({"deletedDomainIds": ["user.db"], "keyringItemsCleared": 2});
    assert!(matches!(
        panel.accept(methods::RESET_RUN, &report),
        After::Notice(_)
    ));
    assert_eq!(panel.view(THEME.glyphs()).rows.len(), 2);
    assert!(
        matches!(panel.key(KeyCode::Enter), Action::Stay),
        "做完只能关"
    );
    assert!(matches!(panel.key(KeyCode::Esc), Action::Close));
}

#[test]
fn stale_reset_plan_previews_again() {
    let mut panel = previewed();
    let again = panel.fail(&remote(
        crate::protocol::account_data::codes::RESET_PLAN_STALE,
    ));
    assert_eq!(again.map(|call| call.method), Some(methods::RESET_PREVIEW));
    assert!(panel.error.is_some(), "说明留着");
    assert!(panel.fail(&remote("STORAGE_RESET_PARTIAL")).is_none());
}

#[test]
fn panels_open_only_when_the_host_lists_them() {
    use crate::app::{Overlay, Screen};
    let mut app = App::new(
        None,
        THEME,
        std::sync::mpsc::channel(),
        crate::bridge::Fallback::Fail,
    );
    app.screen = Screen::Chat;
    app.reset_data_open();
    app.recover_open();
    assert!(app.overlay.is_none(), "老宿主不开");
    app.host = host(json!([DATA_RECOVERY]));
    app.reset_data_open();
    assert!(app.overlay.is_none(), "图形版宿主不开重置");
    app.recover_open();
    let Some(Overlay::AccountData(panel)) = app.overlay.take() else {
        panic!("应打开找回面板");
    };
    let AccountDataOverlay::Recover(recover) = *panel else {
        panic!("应是找回面板");
    };
    assert!(recover.error.is_some(), "没连上也打开，出错说明写在顶上");
}
