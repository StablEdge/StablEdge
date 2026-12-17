use std::sync::mpsc;

use crossterm::event::KeyModifiers;

use super::*;
use crate::app::{App, Overlay};
use crate::bridge::Fallback;
use crate::oauth::{Domain, OAuthPanel, Stage};
use crate::protocol::host_info::{HostInfo, FORGE_TOKEN};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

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

/// 测试用的令牌：一眼看得出不是真的。
const FAKE: &str = "not-a-real-token";

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn ready() -> TokenForm {
    let mut form = TokenForm::new("gitlab", "git.example");
    let reply =
        json!({"url": "https://git.example/-/x", "host": "git.example", "device_flow": false});
    assert!(form.apply_url(&reply));
    form
}

#[test]
fn args_are_platform_then_optional_host() {
    assert_eq!(
        parse_args("GitLab"),
        Some(("gitlab".to_owned(), String::new()))
    );
    assert_eq!(
        parse_args("gitlab  git.example "),
        Some(("gitlab".to_owned(), "git.example".to_owned()))
    );
    assert_eq!(parse_args(""), None);
    assert_eq!(parse_args("a b c"), None, "多写了词按用法错");
}

#[test]
fn params_carry_the_host_and_the_insecure_flag_only_when_set() {
    let form = TokenForm::new("gitlab", "");
    assert_eq!(form.url_params(), json!({"platform": "gitlab"}));
    let mut form = TokenForm::new("gitlab", "http://git.example");
    form.allow_insecure = true;
    assert_eq!(
        form.url_params(),
        json!({"platform": "gitlab", "host": "http://git.example", "allow_insecure_http": true})
    );
    let added = form.add_params(FAKE);
    assert_eq!(
        added["host"], "http://git.example",
        "用户写的主机原样交回，宿主再规范化"
    );
    assert_eq!(added["allow_insecure_http"], true);
    let mut default_host = TokenForm::new("gitlab", "");
    assert!(default_host.apply_url(&json!({"url": "https://h.example/t", "host": "h.example"})));
    assert_eq!(default_host.add_params(FAKE)["host"], "h.example");
}

#[test]
fn bad_url_reply_is_refused() {
    let mut form = TokenForm::new("gitlab", "");
    assert!(!form.apply_url(&json!({"host": "h.example"})));
    assert!(form.url.is_empty());
}

#[test]
fn typing_waits_for_the_address_and_enter_hands_the_token_over() {
    let mut form = TokenForm::new("gitlab", "");
    assert!(!form.paste(FAKE), "还没地址时不收");
    let mut form = ready();
    assert!(form.paste(" not-a-\nreal-token \r\n"));
    assert_eq!(form.input.as_str(), FAKE, "空白和换行去掉");
    assert!(matches!(
        form.key(&key(KeyCode::Char(' '))),
        PanelAction::Stay
    ));
    assert_eq!(form.input.as_str(), FAKE);
    match form.key(&key(KeyCode::Enter)) {
        PanelAction::TokenAdd(token) => assert_eq!(token.as_str(), FAKE),
        _ => panic!("应交出令牌"),
    }
    assert!(form.input.is_empty(), "交出去以后浮层里不留");
    assert!(
        matches!(form.key(&key(KeyCode::Enter)), PanelAction::Stay),
        "空的不交"
    );
    assert!(matches!(form.key(&key(KeyCode::Esc)), PanelAction::Close));
}

#[test]
fn insecure_host_needs_one_more_enter() {
    let mut form = TokenForm::new("gitlab", "http://git.example");
    form.confirm_insecure = true;
    assert!(matches!(
        form.key(&key(KeyCode::Char('x'))),
        PanelAction::Stay
    ));
    assert!(!form.paste(FAKE));
    assert!(matches!(
        form.key(&key(KeyCode::Enter)),
        PanelAction::TokenInsecureOk
    ));
    assert_eq!(form.shown_host(), "http://git.example");
}

#[test]
fn connecting_ignores_everything_but_esc() {
    let mut form = ready();
    form.connecting = true;
    assert!(!form.paste(FAKE));
    assert!(matches!(form.key(&key(KeyCode::Enter)), PanelAction::Stay));
    assert!(matches!(form.key(&key(KeyCode::Esc)), PanelAction::Close));
}

#[test]
fn connected_reply_lists_missing_scopes() {
    let reply = json!({"login": "someone", "host": "git.example", "token_mask": "glp_****",
        "missing_scopes": ["api", "read_user"]});
    let done = parse_connected(&reply).expect("连上了");
    assert_eq!(
        (done.login.as_str(), done.host.as_str(), done.mask.as_str()),
        ("someone", "git.example", "glp_****")
    );
    assert_eq!(done.missing_scopes, "api, read_user");
    let none = parse_connected(&json!({"login": "someone"})).expect("连上了");
    assert!(none.missing_scopes.is_empty());
    assert!(parse_connected(&json!({"host": "git.example"})).is_none());
}

#[test]
fn panel_routes_keys_and_paste_and_clears_the_error() {
    let stage = Stage::Token(Box::new(ready()));
    let mut panel = OAuthPanel::new(Domain::Forge, "git.example", "gitlab", stage);
    panel.error = Some("旧的错".to_owned());
    panel.paste(FAKE);
    assert!(panel.error.is_none(), "改了输入，旧错误作废");
    assert!(panel.flow().is_none());
    assert!(!panel.ticking(0));
    assert!(matches!(
        panel.key(key(KeyCode::Enter)),
        PanelAction::TokenAdd(_)
    ));
}

fn app_with(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

#[test]
fn command_needs_the_capability_and_a_platform() {
    let mut app = app_with(json!([]));
    app.forge_token("gitlab");
    assert!(app.overlay.is_none(), "宿主没报 forge.token 不开浮层");
    let mut app = app_with(json!([FORGE_TOKEN]));
    app.forge_token("");
    assert!(app.overlay.is_none(), "没写平台只提示用法");
}

#[test]
fn url_failure_closes_the_panel_and_says_why() {
    let mut app = app_with(json!([FORGE_TOKEN]));
    app.forge_token("gitlab git.example");
    assert!(app.overlay.is_none());
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { .. })
    ));
}

#[test]
fn add_failure_stays_on_the_panel() {
    let mut app = app_with(json!([FORGE_TOKEN]));
    let stage = Stage::Token(Box::new(ready()));
    let panel = OAuthPanel::new(Domain::Forge, "git.example", "gitlab", stage);
    app.overlay = Some(Overlay::OAuth(Box::new(panel)));
    app.token_add(Zeroizing::new(FAKE.to_owned()));
    let Some(Overlay::OAuth(panel)) = &app.overlay else {
        panic!("登记失败要留在浮层里重粘");
    };
    assert!(panel.error.is_some());
    assert!(
        matches!(&panel.stage, Stage::Token(form) if !form.connecting && form.input.is_empty())
    );
}
