//! `/sync` 面板（方案 C t1e）：按键 → 发什么请求（断开先确认、凭据遮蔽、接单整份保存、
//! 目标选择带基准版本）、校验结果的提示、能力位。`/schedule`、`/secret-groups` 和 App 入口在
//! `schedule_groups_tests.rs`（共用这里的夹具）。

use std::sync::mpsc;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::sync_panel::{Item, SyncPanel, SyncTab};
use super::*;
use crate::app::{App, Screen};
use crate::bridge::Fallback;
use crate::i18n::{t, tf};
use crate::protocol::host_info::HostInfo;
use crate::protocol::sync as m;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

pub(super) const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

pub(super) fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = host(capabilities);
    app
}

/// 期望一次调用，取出方法名和参数。
pub(super) fn called(action: Action) -> (&'static str, Value, Then) {
    match action {
        Action::Call(request) => (request.method, request.params, request.then),
        _ => panic!("expected a call"),
    }
}

pub(super) fn stays(action: Action) -> bool {
    matches!(action, Action::Stay)
}

fn platforms_panel() -> SyncPanel {
    let mut panel = SyncPanel::new(true, false).expect("tab");
    let platforms = json!({"items": [{
        "platform": "p1",
        "available": true,
        "credentialFields": ["token", "email"],
        "storedFields": ["token"],
        "binding": {"target": "o/r", "options": {"k": 1}, "enabled": true, "revision": 3},
        "pendingOutbox": 0,
        "failedOutbox": 2,
    }, {
        "platform": "p2",
        "available": true,
        "credentialFields": [],
        "storedFields": [],
    }]});
    panel.fill(Slot::Platforms, Ok(platforms));
    panel.fill(Slot::Conflicts, Ok(json!({"items": []})));
    panel
}

#[test]
fn sync_tabs_follow_capabilities() {
    assert!(SyncPanel::new(false, false).is_none());
    assert_eq!(
        SyncPanel::new(true, false).unwrap().tabs,
        [SyncTab::Platforms]
    );
    let intake = SyncPanel::new(false, true).unwrap();
    assert_eq!(intake.tabs, [SyncTab::Intake, SyncTab::Sources]);
    assert_eq!(intake.tab, SyncTab::Intake);
}

#[test]
fn flags_follow_the_host_and_old_hosts_get_nothing() {
    assert_eq!(flags(&HostInfo::parse(&json!({}))), [false; 3]);
    assert_eq!(flags(&host(json!([]))), [false; 3]);
    assert_eq!(flags(&host(json!(["intake.manage"]))), [true, false, false]);
    let all = json!([
        "issue_sync.manage",
        "intake.manage",
        "schedules.manage",
        "secret_env.groups"
    ]);
    assert_eq!(flags(&host(all)), [true; 3]);
}

#[test]
fn disconnect_asks_first_and_carries_confirm() {
    let mut panel = platforms_panel();
    assert!(stays(panel.key(KeyCode::Char('d'))));
    assert!(panel.confirm.is_some());
    assert!(stays(panel.key(KeyCode::Esc)));
    assert!(panel.confirm.is_none(), "Esc 作罢");
    panel.key(KeyCode::Char('d'));
    let (method, params, then) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUE_SYNC_DISCONNECT);
    assert_eq!(params, json!({"platform": "p1", "confirm": true}));
    assert_eq!(then, Then::Reload);
}

#[test]
fn credentials_are_masked_and_sent_once() {
    let mut panel = platforms_panel();
    panel.key(KeyCode::Enter);
    panel.key(KeyCode::Char('a'));
    panel.key(KeyCode::Char('b'));
    let footer = panel.credentials.as_ref().unwrap().form.footer();
    assert!(footer[0].0.ends_with("**_"), "{}", footer[0].0);
    assert!(!footer.iter().any(|(line, _)| line.contains("ab")));
    panel.key(KeyCode::Enter);
    panel.key(KeyCode::Char('x'));
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUE_SYNC_CREDENTIALS_SAVE);
    assert_eq!(
        params,
        json!({"platform": "p1", "fields": {"token": "ab", "email": "x"}})
    );
    assert!(panel.credentials.is_none(), "值不留在面板里");
}

#[test]
fn platforms_without_fields_only_get_a_note() {
    let mut panel = platforms_panel();
    panel.key(KeyCode::Down);
    assert!(stays(panel.key(KeyCode::Enter)));
    assert!(panel.credentials.is_none());
    assert_eq!(panel.note, Some(t("tui:sync.credentials.none")));
    // 没有绑定的平台不能启停、校验。
    assert!(stays(panel.key(KeyCode::Char('e'))));
    assert!(stays(panel.key(KeyCode::Char('v'))));
}

#[test]
fn binding_toggle_keeps_target_options_and_revision() {
    let mut panel = platforms_panel();
    let (method, params, _) = called(panel.key(KeyCode::Char('e')));
    assert_eq!(method, m::ISSUE_SYNC_BINDING_SAVE);
    assert_eq!(
        params,
        json!({"platform": "p1", "target": "o/r", "options": {"k": 1}, "enabled": false, "baseRevision": 3})
    );
}

#[test]
fn picking_a_new_target_drops_old_options_but_keeps_revision() {
    let mut panel = platforms_panel();
    let (method, _, then) = called(panel.key(KeyCode::Char('b')));
    assert_eq!(method, m::ISSUE_SYNC_TARGETS);
    assert_eq!(then, Then::Targets("p1".to_owned()));
    let empty = panel.accept(&then, &json!({"items": []}));
    assert_eq!(empty, Some(t("tui:sync.targets.empty")));
    let listed =
        json!({"items": [{"target": "o/r", "label": "R"}, {"target": "o/s", "label": "S"}]});
    assert_eq!(panel.accept(&then, &listed), None);
    assert!(panel.picker.is_some());
    panel.key(KeyCode::Down);
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUE_SYNC_BINDING_SAVE);
    assert_eq!(
        params,
        json!({"platform": "p1", "target": "o/s", "options": {}, "enabled": true, "baseRevision": 3})
    );
    assert!(panel.picker.is_none());
}

#[test]
fn verify_outcome_says_what_is_missing() {
    let mut panel = platforms_panel();
    assert_eq!(panel.accept(&Then::Verify, &json!({"ok": true})), None);
    let missing = json!({"ok": false, "missingPermissions": ["a", "b"]});
    assert_eq!(
        panel.accept(&Then::Verify, &missing),
        Some(tf("tui:sync.verify.missing", &[("list", "a, b")]))
    );
    let failed = json!({"ok": false, "missingScopes": [], "message": "nope"});
    assert_eq!(
        panel.accept(&Then::Check, &failed),
        Some(tf("tui:sync.verify.failed", &[("reason", "nope")]))
    );
}

fn intake_panel() -> SyncPanel {
    let mut panel = SyncPanel::new(false, true).unwrap();
    let view = json!({"settings": {
        "mode": "observe",
        "allowlist": [],
        "github": {"enabled": true},
        "feishu": {"enabled": false},
        "team": {"enabled": false},
    }, "teamEdition": false});
    panel.fill(Slot::Intake, Ok(view));
    panel
}

#[test]
fn intake_switches_come_from_settings_without_retired_ones() {
    let panel = intake_panel();
    let items = panel.items();
    assert_eq!(items.first(), Some(&Item::Mode));
    assert_eq!(items.last(), Some(&Item::PollNow));
    assert!(items.contains(&Item::Switch("github".to_owned())));
    assert!(items.contains(&Item::Switch("feishu".to_owned())));
    assert!(!items.contains(&Item::Switch("team".to_owned())));
    assert!(!items.contains(&Item::Switch("allowlist".to_owned())));
}

#[test]
fn intake_mode_cycles_and_saves_the_whole_settings() {
    let mut panel = intake_panel();
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::INTAKE_SETTINGS_SAVE);
    assert_eq!(params["mode"], "auto");
    assert_eq!(params["github"]["enabled"], true, "其余字段照旧");
    assert_eq!(params["allowlist"], json!([]));
}

#[test]
fn intake_switch_toggles_and_checks() {
    let mut panel = intake_panel();
    let at = panel
        .items()
        .iter()
        .position(|item| *item == Item::Switch("feishu".to_owned()))
        .unwrap();
    panel.cursor = at;
    let (_, params, _) = called(panel.key(KeyCode::Char(' ')));
    assert_eq!(params["feishu"]["enabled"], true);
    let (method, params, then) = called(panel.key(KeyCode::Char('v')));
    assert_eq!(method, m::INTAKE_CHECK);
    assert_eq!(params, json!({"source": "feishu"}));
    assert_eq!(then, Then::Check);
}

#[test]
fn switching_tabs_reloads_only_that_tab() {
    let mut panel = intake_panel();
    assert!(matches!(panel.key(KeyCode::Tab), Action::Reload));
    assert_eq!(panel.tab, SyncTab::Sources);
    let loads = panel.loads();
    assert_eq!(loads.len(), 1);
    assert_eq!(loads[0].method, m::EXT_SOURCE_STATUS);
    panel.fill(
        Slot::Sources,
        Ok(json!({"items": [{"source": "s1", "kind": "issue", "enabled": false}]})),
    );
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::EXT_SOURCE_SET_ENABLED);
    assert_eq!(params, json!({"source": "s1", "enabled": true}));
    let (method, _, _) = called(panel.key(KeyCode::Char('r')));
    assert_eq!(method, m::EXT_SOURCE_REFRESH);
}
