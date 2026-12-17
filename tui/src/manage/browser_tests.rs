//! 「浏览器」页签：有哪些行、按键状态机（删除先确认、Esc、换归属、换页签）、表单的密码缓冲、
//! 发给宿主的参数形状、页签跳过；没连接时拉内容和保存怎么收场。

use std::sync::mpsc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::json;
use zeroize::Zeroizing;

use super::app_browser::upsert_params;
use super::form::push_secret;
use super::*;
use crate::app::App;
use crate::bridge::Fallback;
use crate::manage::{ManagePanel, Tab, View};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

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

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn typed(view: &mut BrowserView, text: &str) {
    for c in text.chars() {
        view.key(&key(KeyCode::Char(c)));
    }
}

fn credential(id: &str, domain: &str, username: &str) -> Credential {
    Credential {
        id: id.to_owned(),
        domain: domain.to_owned(),
        username: username.to_owned(),
        verified: false,
    }
}

fn settings(mode: &str, remembered: u64) -> AgentSettings {
    AgentSettings {
        login_mode: mode.to_owned(),
        remembered_sites: remembered,
        backend: "edge_cdp".to_owned(),
        active_sessions: 1,
    }
}

fn full_view() -> BrowserView {
    BrowserView {
        vault: Section::Ready(vec![
            credential("c1", "a.example", "alice"),
            credential("c2", "b.example", "bob"),
        ]),
        settings: Section::Ready(settings("ask", 2)),
        ..BrowserView::default()
    }
}

fn browser(action: PanelAction) -> Option<BrowserAction> {
    match action {
        PanelAction::Browser(action) => Some(action),
        _ => None,
    }
}

#[test]
fn rows_follow_what_the_host_gave() {
    let view = full_view();
    assert_eq!(
        view.rows(),
        vec![
            BrowserRow::Credential(0),
            BrowserRow::Credential(1),
            BrowserRow::Add,
            BrowserRow::Mode("auto"),
            BrowserRow::Mode("ask"),
            BrowserRow::Mode("off"),
            BrowserRow::Clear,
        ]
    );
    // 没有保管箱、也没有记住的站点：只剩登录方式三行。
    let view = BrowserView {
        settings: Section::Ready(settings("auto", 0)),
        ..BrowserView::default()
    };
    assert_eq!(view.rows().len(), LOGIN_MODES.len());
    assert!(BrowserView::default().rows().is_empty());
}

#[test]
fn delete_asks_first_and_sends_the_id() {
    let mut view = full_view();
    view.key(&key(KeyCode::Down));
    view.key(&key(KeyCode::Char('d')));
    assert!(matches!(view.sub, Sub::ConfirmDelete(1)));
    let action = browser(view.key(&key(KeyCode::Char('y'))));
    assert_eq!(action, Some(BrowserAction::Delete("c2".to_owned())));
    assert!(matches!(view.sub, Sub::List));
    // 确认时按 Esc：不删，回列表。
    view.key(&key(KeyCode::Delete));
    assert!(matches!(view.key(&key(KeyCode::Esc)), PanelAction::Stay));
    assert!(matches!(view.sub, Sub::List));
    // 不在账号行上按 D 不问。
    view.cursor = 2;
    view.key(&key(KeyCode::Char('d')));
    assert!(matches!(view.sub, Sub::List));
}

#[test]
fn list_keys_close_switch_owner_and_change_tab() {
    let mut view = full_view();
    assert!(matches!(view.key(&key(KeyCode::Esc)), PanelAction::Close));
    let tab = browser(view.key(&key(KeyCode::Tab)));
    assert_eq!(tab, Some(BrowserAction::Tab(true)));
    let back = browser(view.key(&key(KeyCode::BackTab)));
    assert_eq!(back, Some(BrowserAction::Tab(false)));
    view.cursor = 1;
    assert_eq!(
        browser(view.key(&key(KeyCode::Char('o')))),
        Some(BrowserAction::Reload)
    );
    assert_eq!(view.owner, Owner::Agent);
    assert_eq!(view.cursor, 0);
    assert_eq!(view.owner.wire(), owners::AGENT);
    // 宿主没有保管箱：O 不换归属。
    let mut bare = BrowserView::default();
    assert!(matches!(
        bare.key(&key(KeyCode::Char('o'))),
        PanelAction::Stay
    ));
    assert_eq!(bare.owner, Owner::User);
}

#[test]
fn enter_on_settings_rows() {
    let mut view = full_view();
    view.cursor = 4; // 现在的「询问」：不用再设。
    assert!(matches!(view.key(&key(KeyCode::Enter)), PanelAction::Stay));
    view.cursor = 5;
    let action = browser(view.key(&key(KeyCode::Enter)));
    assert_eq!(action, Some(BrowserAction::SetMode("off")));
    view.cursor = 6;
    view.key(&key(KeyCode::Enter));
    assert!(matches!(view.sub, Sub::ConfirmClear));
    let action = browser(view.key(&key(KeyCode::Enter)));
    assert_eq!(action, Some(BrowserAction::ClearChoices));
    view.cursor = 0;
    view.key(&key(KeyCode::Enter));
    let Sub::Form(form) = &view.sub else {
        panic!("回车打开编辑表单");
    };
    assert_eq!(form.id.as_deref(), Some("c1"));
    assert_eq!(form.field, FIELD_PASSWORD);
    assert!(form.password.is_empty());
}

#[test]
fn form_keeps_the_password_out_of_the_text_fields() {
    let mut view = full_view();
    view.key(&key(KeyCode::Char('n')));
    typed(&mut view, "new.example");
    view.key(&key(KeyCode::Tab));
    typed(&mut view, "carol");
    // 没填全：不交出去，说一句。
    assert!(matches!(view.key(&key(KeyCode::Enter)), PanelAction::Stay));
    let Sub::Form(form) = &view.sub else {
        panic!("表单还开着");
    };
    assert!(form.error.is_some());
    view.key(&key(KeyCode::Tab));
    typed(&mut view, "s3cret");
    assert!(view.paste("!\n"));
    let Sub::Form(form) = &view.sub else {
        panic!("表单还开着");
    };
    assert_eq!(form.domain, "new.example");
    assert_eq!(form.username, "carol");
    assert_eq!(form.password.as_str(), "s3cret!");
    assert!(form.error.is_none());
    let action = browser(view.key(&key(KeyCode::Enter)));
    assert_eq!(action, Some(BrowserAction::Save));
    // Ctrl+U 清空密码；Esc 收起表单。
    view.key(&KeyEvent::new(KeyCode::Char('u'), KeyModifiers::CONTROL));
    let Sub::Form(form) = &view.sub else {
        panic!("表单还开着");
    };
    assert!(form.password.is_empty());
    view.key(&key(KeyCode::Esc));
    assert!(matches!(view.sub, Sub::List));
    assert!(!view.paste("x"));
}

#[test]
fn secret_buffer_grows_without_losing_text() {
    let mut secret = Zeroizing::new(String::new());
    let long: String = "p".repeat(200);
    for c in long.chars() {
        push_secret(&mut secret, c);
    }
    push_secret(&mut secret, '密');
    assert_eq!(secret.as_str(), format!("{long}密"));
    assert!(secret.capacity() >= secret.len());
}

#[test]
fn upsert_params_carry_id_only_when_editing() {
    let new = upsert_params(None, "a.example", "alice", "pw", Owner::User);
    assert_eq!(
        new,
        json!({ "domain": "a.example", "username": "alice", "password": "pw", "owner": "user" })
    );
    let edit = upsert_params(Some("c1"), "a.example", "alice", "pw", Owner::Agent);
    assert_eq!(edit["id"], "c1");
    assert_eq!(edit["owner"], "agent");
    assert!(edit.get("scope_token").is_none());
}

#[test]
fn tab_steps_skip_hidden_tabs() {
    let without = |tab: Tab| tab != Tab::Browser;
    assert_eq!(Tab::Cli.step_in(true, without), Tab::More);
    assert_eq!(Tab::More.step_in(false, without), Tab::Cli);
    assert_eq!(Tab::Cli.step_in(true, |_| true), Tab::Browser);
    assert_eq!(Tab::Browser.step_in(true, |_| true), Tab::More);
    assert_eq!(Tab::Skills.step_in(true, |_| false), Tab::Skills);
}

fn app(capabilities: serde_json::Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.host = crate::protocol::host_info::HostInfo::parse(
        &json!({"host": {"capabilities": capabilities}}),
    );
    app
}

fn view(panel: &ManagePanel) -> &BrowserView {
    match &panel.view {
        View::Browser(view) => view,
        _ => panic!("停在浏览器页签上"),
    }
}

#[test]
fn entering_the_tab_loads_only_what_the_host_lists() {
    // 没连接：列了的那块拉失败（说原因），没列的那块不调。
    let mut app = app(json!([caps::VAULT]));
    let mut panel = ManagePanel::new(Tab::Browser, Vec::new(), false);
    app.browser_enter(&mut panel);
    assert!(matches!(view(&panel).vault, Section::Failed(_)));
    assert!(matches!(view(&panel).settings, Section::Unsupported));
    // 别的页签不动。
    let mut other = ManagePanel::new(Tab::Cli, Vec::new(), false);
    app.browser_enter(&mut other);
    assert!(matches!(other.view, View::List));
}

#[test]
fn failed_save_keeps_the_form_and_says_why() {
    let mut app = app(json!([caps::VAULT]));
    let mut panel = ManagePanel::new(Tab::Browser, Vec::new(), false);
    let mut form = CredentialForm::new();
    form.domain = "a.example".to_owned();
    form.username = "alice".to_owned();
    push_secret(&mut form.password, 'x');
    panel.view = View::Browser(Box::new(BrowserView {
        vault: Section::Ready(Vec::new()),
        sub: Sub::Form(Box::new(form)),
        ..BrowserView::default()
    }));
    app.browser_act(&mut panel, BrowserAction::Save);
    let Sub::Form(form) = &view(&panel).sub else {
        panic!("保存失败留在表单里");
    };
    assert!(form.error.is_some());
    assert_eq!(form.password.as_str(), "x");
    // 换页签：回列表、换到下一个页签。
    app.browser_act(&mut panel, BrowserAction::Tab(true));
    assert!(matches!(panel.view, View::List));
    assert_eq!(panel.tab, Tab::More);
}
