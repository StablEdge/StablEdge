//! `/issues` 面板（支 7b）：能力位、推送、列表 / 详情要拉什么、按状态给哪些操作、破坏性操作先确认
//! 并带 `confirm: true`、同事任务菜单、写失败的重拉。App 入口和推送在 `app_tests.rs`，
//! `/questions`、`/allowlist` 的测试在各自模块旁边。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::detail::{Detail, Op};
use super::list::audit_line;
use super::*;
use crate::i18n::t;
use crate::protocol::issues as m;
use crate::sync_panels::Then;

/// 测试共用的主题（同 `sync_panels` 的测试）。
pub(super) const THEME: crate::theme::Theme = crate::theme::Theme {
    depth: crate::theme::Depth::True,
    light: false,
    glyph_set: crate::theme::GlyphSet::Full,
    profile: crate::theme::RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

pub(super) fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

fn called(action: Action) -> (&'static str, Value) {
    match action {
        Action::Call(request) => {
            assert_eq!(request.then, Then::Reload, "always reload after write");
            (request.method, request.params)
        }
        _ => panic!("expected a call"),
    }
}

fn stays(action: Action) -> bool {
    matches!(action, Action::Stay)
}

fn typed(panel: &mut IssuesPanel, text: &str) {
    for c in text.chars() {
        assert!(stays(panel.key(KeyCode::Char(c))));
    }
}

/// 详情已拉到的面板：任务、待办状态、回写、执行权限按参数给。
fn detail_panel(issue: Value, todo: Value, writeback: Value, cap: Value) -> IssuesPanel {
    let mut panel = IssuesPanel::new(true);
    panel.detail = Some(Detail::new("i1"));
    let get = json!({"issue": issue, "todo": todo, "links": [], "history": [], "mandate": null});
    panel.fill(Slot::Part(m::ISSUES_GET), Ok(get));
    panel.fill(Slot::Part(m::ISSUES_WRITEBACK_GET), Ok(writeback));
    panel.fill(Slot::Part(m::ISSUES_EXEC_CAP_GET), Ok(cap));
    panel
}

fn ops(panel: &IssuesPanel) -> Vec<Op> {
    panel.detail.as_ref().expect("detail").ops(panel.collab)
}

#[test]
fn flags_follow_the_host_and_old_hosts_get_nothing() {
    assert_eq!(flags(&HostInfo::parse(&json!({}))), [false; 3]);
    assert_eq!(
        flags(&host(json!(["questions.manage"]))),
        [false, true, false]
    );
    let all = json!(["issues.manage", "questions.manage", "dispatch.allowlist"]);
    assert_eq!(flags(&host(all)), [true; 3]);
}

#[test]
fn only_this_familys_events_are_pushes() {
    assert!(is_push(m::events::ISSUES_CHANGED));
    assert!(is_push(m::events::QUESTIONS_CHANGED));
    assert!(is_push(m::events::DISPATCH_ALLOWLIST_CHANGED));
    assert!(
        !is_push("issue_changed"),
        "host-internal event name is not a push"
    );
    assert!(!is_push("manage_changed"));
}

#[test]
fn list_starts_on_open_issues_and_tab_switches_to_all() {
    let mut panel = IssuesPanel::new(false);
    let loads = panel.loads();
    let methods: Vec<&str> = loads.iter().map(|load| load.method).collect();
    assert_eq!(methods, [m::ISSUES_LIST, m::ISSUES_EXT_AUDIT_PENDING_COUNT]);
    assert_eq!(loads[0].params, json!({"open_only": true}));
    assert!(matches!(panel.key(KeyCode::Tab), Action::Reload));
    assert_eq!(panel.loads()[0].params, json!({"open_only": false}));
}

#[test]
fn enter_opens_the_detail_with_its_five_loads() {
    let mut panel = IssuesPanel::new(false);
    let items = json!({"items": [{"id": "i9", "title": "T", "status": "running"}]});
    panel.fill(Slot::Part(m::ISSUES_LIST), Ok(items));
    assert!(matches!(panel.key(KeyCode::Enter), Action::Reload));
    let loads = panel.loads();
    let methods: Vec<&str> = loads.iter().map(|load| load.method).collect();
    assert_eq!(
        methods,
        [
            m::ISSUES_GET,
            m::ISSUES_WRITEBACK_GET,
            m::ISSUES_EXEC_CAP_GET,
            m::ISSUES_PROGRESS,
            m::ISSUES_DISPATCH_RECORDS
        ]
    );
    assert_eq!(loads[0].params, json!({"id": "i9"}));
    assert_eq!(loads[1].params, json!({"issue_id": "i9"}));
    assert!(
        matches!(panel.key(KeyCode::Esc), Action::Reload),
        "Esc back to list"
    );
    assert!(panel.detail.is_none());
}

#[test]
fn only_the_main_loads_put_errors_on_top() {
    let mut panel = IssuesPanel::new(false);
    panel.fill(
        Slot::Part(m::ISSUES_EXT_AUDIT_PENDING_COUNT),
        Err("x".into()),
    );
    assert!(panel.error.is_none(), "audit count failure stays silent");
    panel.fill(Slot::Part(m::ISSUES_LIST), Err("down".into()));
    assert_eq!(panel.error.as_deref(), Some("down"));
    assert!(panel.view(THEME.glyphs()).banner.is_some());
}

#[test]
fn audit_line_hides_when_nothing_is_pending() {
    assert_eq!(audit_line(&json!({"audit": 0, "context": 0})), None);
    let line = audit_line(&json!({"audit": 3, "context": 1})).expect("line");
    assert!(line.contains('3') && line.contains('1'), "{line}");
}

#[test]
fn ops_follow_the_issue_state() {
    let review = detail_panel(
        json!({"id": "i1", "status": "awaiting_review", "escalationTier": null}),
        json!({"deleted": false, "deletable": true, "private": false}),
        json!({"supported": true, "effectId": "e1", "state": "draft"}),
        json!({"applicable": true, "effective": "deny", "manual": null}),
    );
    let got = ops(&review);
    for op in [
        Op::Reply,
        Op::Accept,
        Op::Reject,
        Op::Stop,
        Op::Delete,
        Op::Private,
    ] {
        assert!(got.contains(&op), "{op:?} in {got:?}");
    }
    for op in [Op::WritebackSend, Op::WritebackSkip, Op::CapRelease] {
        assert!(got.contains(&op), "{op:?} in {got:?}");
    }
    for op in [
        Op::Restore,
        Op::WritebackOpen,
        Op::WritebackRetry,
        Op::CapRevoke,
        Op::CapClear,
    ] {
        assert!(!got.contains(&op), "{op:?} not in {got:?}");
    }
    assert!(!got.contains(&Op::Colleague), "not a colleague task");

    let ended = detail_panel(
        json!({"id": "i1", "status": "ended"}),
        json!({"deleted": true, "restorable": true}),
        json!({"supported": true, "effectId": "e1", "state": "failed"}),
        json!({"applicable": false}),
    );
    let got = ops(&ended);
    assert_eq!(got, [Op::Restore, Op::WritebackRetry]);
}

#[test]
fn delete_asks_first_and_carries_confirm() {
    let mut panel = detail_panel(
        json!({"id": "i1", "status": "idle"}),
        json!({"deletable": true}),
        Value::Null,
        Value::Null,
    );
    assert!(stays(panel.key(KeyCode::Char('d'))));
    assert!(stays(panel.key(KeyCode::Esc)), "Esc cancels");
    assert!(panel.prompt.is_none());
    panel.key(KeyCode::Char('d'));
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUES_DELETE);
    assert_eq!(params, json!({"id": "i1", "confirm": true}));
}

#[test]
fn stop_takes_a_reason_then_confirms() {
    let mut panel = detail_panel(
        json!({"id": "i1", "status": "running"}),
        json!({}),
        Value::Null,
        Value::Null,
    );
    panel.key(KeyCode::Char('s'));
    typed(&mut panel, "dup");
    assert!(
        stays(panel.key(KeyCode::Enter)),
        "reason still needs confirm"
    );
    let (method, params) = called(panel.key(KeyCode::Char('y')));
    assert_eq!(method, m::ISSUES_STOP);
    assert_eq!(
        params,
        json!({"id": "i1", "reason": "dup", "confirm": true})
    );
}

#[test]
fn release_exec_cap_confirms_but_revoke_does_not() {
    let cap = json!({"applicable": true, "effective": "deny", "manual": "deny"});
    let mut panel = detail_panel(
        json!({"id": "i1", "status": "idle"}),
        json!({}),
        Value::Null,
        cap,
    );
    assert!(stays(panel.key(KeyCode::Char('a'))));
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUES_EXEC_CAP_RELEASE);
    assert_eq!(params, json!({"issue_id": "i1", "confirm": true}));
    let (method, params) = called(panel.key(KeyCode::Char('f')));
    assert_eq!(method, m::ISSUES_EXEC_CAP_CLEAR);
    assert_eq!(params, json!({"issue_id": "i1"}));
}

#[test]
fn create_builds_a_self_todo() {
    let mut panel = IssuesPanel::new(false);
    panel.key(KeyCode::Char('n'));
    typed(&mut panel, "T");
    panel.key(KeyCode::Enter);
    typed(&mut panel, "D");
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUES_CREATE);
    let input = &params["input"];
    assert_eq!(input["title"], "T");
    assert_eq!(input["description"], "D");
    assert_eq!(input["assigneeKind"], "self");
    assert_eq!(input["priority"], 0);
    assert_eq!(input["links"], json!([]));
}

/// 同事任务只有团队版有（Me 档详情里不给这一项）。
#[cfg(not(feature = "me"))]
#[test]
fn colleague_menu_needs_the_capability_and_recall_confirms() {
    let issue = json!({"id": "i1", "status": "running",
        "colleague": {"shareUuid": "s1", "role": "assigner"}});
    let mut panel = detail_panel(issue.clone(), json!({}), Value::Null, Value::Null);
    assert!(ops(&panel).contains(&Op::Colleague));
    panel.key(KeyCode::Char('c'));
    assert!(panel.menu.is_some());
    assert!(
        stays(panel.key(KeyCode::Char('5'))),
        "recall confirms first"
    );
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::COLLEAGUE_TASK_ACTION);
    assert_eq!(
        params,
        json!({"shareUuid": "s1", "action": "recall", "confirm": true})
    );

    panel.key(KeyCode::Char('c'));
    let (_, params) = called(panel.key(KeyCode::Char('4')));
    assert_eq!(params, json!({"shareUuid": "s1", "action": "nudge"}));

    let mut old = detail_panel(issue, json!({}), Value::Null, Value::Null);
    old.collab = false;
    assert!(
        !ops(&old).contains(&Op::Colleague),
        "host lacks the collab family"
    );
}

#[test]
fn pushes_reload_only_an_idle_panel_on_the_same_issue() {
    let mut panel = IssuesPanel::new(false);
    assert!(
        panel.wants(&json!({"issue_id": "any"})),
        "list wants every issue"
    );
    panel.detail = Some(Detail::new("i1"));
    assert!(panel.wants(&json!({"issue_id": "i1"})));
    assert!(!panel.wants(&json!({"issue_id": "i2"})));
    assert!(panel.wants(&json!({"issue_id": null})), "full reload");
    let issue = json!({"id": "i1", "status": "running"});
    let mut panel = detail_panel(issue, json!({}), Value::Null, Value::Null);
    panel.key(KeyCode::Char('r'));
    assert!(panel.prompt.is_some());
    assert!(
        !panel.wants(&json!({"issue_id": "i1"})),
        "typing is not interrupted"
    );
}

#[test]
fn only_question_conflicts_reload_before_flashing() {
    let conflict = RemoteError {
        code: m::QUESTION_STATE_CONFLICT.to_owned(),
        ..RemoteError::default()
    };
    let questions = SyncOverlay::Issues(Box::new(IssuesOverlay::Questions(QuestionsPanel::new())));
    assert_eq!(
        questions.reject(&conflict),
        Some(t("tui:questions.conflict"))
    );
    let other = RemoteError {
        code: "QUESTION_BATCH_INVALID".to_owned(),
        ..RemoteError::default()
    };
    assert_eq!(questions.reject(&other), None);
    let issues = SyncOverlay::Issues(Box::new(IssuesOverlay::Issues(Box::new(IssuesPanel::new(
        false,
    )))));
    assert_eq!(issues.reject(&conflict), None);
    assert!(questions.listens(m::events::QUESTIONS_CHANGED, &Value::Null));
    assert!(!questions.listens(m::events::ISSUES_CHANGED, &Value::Null));
}
