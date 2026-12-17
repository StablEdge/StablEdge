//! 连接类浮层的线上形状与插件面板：插件列表 / 管理按键、安装预览与参数、渠道 / 总览 / 待审解析、
//! 二维码矩阵。扫码、连接中心与向导的按键在 `connect_flow_tests.rs`，App 接线在
//! `connect_app_tests.rs`。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use super::channels::{parse_overview, parse_peers, Channels, Provider};
use super::install::{Blocked, InstallAction, PluginInstall, Preview, Row};
use super::plugins::{parse_list, Confirm, PluginAction, PluginManage};
use super::scan::parse_modules;

#[path = "connect_app_tests.rs"]
mod app;
#[path = "connect_flow_tests.rs"]
mod flow;

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn chars(text: &str) -> Vec<KeyEvent> {
    text.chars().map(|c| key(KeyCode::Char(c))).collect()
}

fn plugins() -> PluginManage {
    PluginManage::new(parse_list(&json!({"plugins": [
        {"plugin_id": "a", "name": "Alpha", "version": "1.0", "status": "enabled",
         "builtin": true, "removable": false},
        {"plugin_id": "b", "status": "disabled", "removable": true},
        {"name": "no id"},
    ]})))
}

#[test]
fn plugin_list_drops_items_without_id_and_falls_back_to_id_for_name() {
    let panel = plugins();
    assert_eq!(panel.items.len(), 2);
    assert!(panel.items[0].enabled() && panel.items[0].builtin);
    assert_eq!(panel.items[1].name, "b");
    assert!(!panel.items[1].enabled());
}

#[test]
fn plugin_keys_toggle_and_uninstall_needs_confirm_with_optional_purge() {
    let mut panel = plugins();
    let disable = PluginAction::Disable("a".into());
    assert_eq!(panel.key(key(KeyCode::Enter)), disable);
    // 内置插件不能卸载：D 不进确认。
    assert_eq!(panel.key(key(KeyCode::Char('d'))), PluginAction::Stay);
    assert!(panel.confirm.is_none());
    panel.key(key(KeyCode::Down));
    let enable = PluginAction::Enable {
        id: "b".into(),
        replace: false,
    };
    assert_eq!(panel.key(key(KeyCode::Enter)), enable);
    panel.key(key(KeyCode::Char('d')));
    let confirm = Confirm::Uninstall {
        id: "b".into(),
        purge: false,
    };
    assert_eq!(panel.confirm, Some(confirm));
    panel.key(key(KeyCode::Char('p')));
    let uninstall = PluginAction::Uninstall {
        id: "b".into(),
        purge: true,
    };
    assert_eq!(panel.key(key(KeyCode::Enter)), uninstall);
    // 别的键一律取消确认。
    panel.confirm = Some(Confirm::Replace { id: "b".into() });
    assert_eq!(panel.key(key(KeyCode::Esc)), PluginAction::Stay);
    assert!(panel.confirm.is_none());
}

#[test]
fn plugin_replace_confirm_retries_with_replace() {
    let mut panel = plugins();
    panel.confirm = Some(Confirm::Replace { id: "b".into() });
    let enable = PluginAction::Enable {
        id: "b".into(),
        replace: true,
    };
    assert_eq!(panel.key(key(KeyCode::Char('y'))), enable);
}

#[test]
fn plugin_path_input_takes_paste_without_control_chars() {
    let mut panel = plugins();
    panel.paste("ignored");
    assert!(panel.path.is_none());
    panel.key(key(KeyCode::Char('a')));
    panel.paste("  C:\\pkgs\\x.seplugin\r\n");
    let preview = PluginAction::Preview("C:\\pkgs\\x.seplugin".into());
    assert_eq!(panel.key(key(KeyCode::Enter)), preview);
    assert!(panel.path.is_none());
}

#[test]
fn plugin_item_null_removes_and_clamps_cursor() {
    let mut panel = plugins();
    panel.cursor = 1;
    panel.confirm = Some(Confirm::Uninstall {
        id: "b".into(),
        purge: false,
    });
    panel.apply_item("b", &Value::Null);
    assert_eq!(panel.items.len(), 1);
    assert_eq!(panel.cursor, 0);
    assert!(panel.confirm.is_none());
    panel.apply_item("a", &json!({"plugin_id": "a", "status": "disabled"}));
    assert!(!panel.items[0].enabled());
}

fn preview(signature: &str, trusted: bool) -> Preview {
    let workers: Vec<&str> = if trusted { vec!["w1"] } else { Vec::new() };
    Preview::parse(&json!({
        "preview_id": "pv1", "plugin_id": "p", "name": "Pkg", "version": "2.0",
        "publisher": "Acme", "signature": signature, "upgrade_from": "1.0",
        "permissions": {
            "required": [{"permission": "net"}],
            "optional": [
                {"permission": "fs", "worker": "host"},
                {"permission": "cam", "worker": "w1"},
                {},
            ],
        },
        "trusted_workers": workers,
        "credential_changes": [{"credential_id": "c1"}, {"credential_id": "c2", "label": "Token"}],
    }))
    .expect("完整预览")
}

#[test]
fn preview_parse_requires_ids_and_reads_permissions() {
    assert!(Preview::parse(&json!({"plugin_id": "p"})).is_none());
    assert!(Preview::parse(&json!({"preview_id": "x"})).is_none());
    let p = preview("official", false);
    assert_eq!(p.upgrade_from.as_deref(), Some("1.0"));
    assert_eq!(p.required.len(), 1);
    assert_eq!(p.optional.len(), 2);
    assert!(p.optional[0].selectable() && !p.optional[1].selectable());
    let removed = vec!["c1".to_owned(), "Token".to_owned()];
    assert_eq!(p.credentials_removed, removed);
}

#[test]
fn install_params_grant_only_host_permissions_and_carry_confirm() {
    let mut panel = PluginInstall::new("C:\\x.seplugin".into(), preview("official", false));
    assert_eq!(panel.rows(), vec![Row::Optional(0), Row::Install]);
    panel.granted = vec![true, true];
    let params = panel.params();
    let granted = json!([{"permission": "fs", "worker": "host"}]);
    assert_eq!(params["granted_optional_permissions"], granted);
    assert_eq!(params["confirm"], json!(true));
    assert_eq!(params["developer_mode"], json!(false));
    assert_eq!(params["preview_id"], json!("pv1"));
}

#[test]
fn unsigned_trusted_package_needs_both_ticks_then_two_step_confirm() {
    let mut panel = PluginInstall::new("x".into(), preview("unsigned", true));
    assert_eq!(panel.blocked(), Some(Blocked::NeedDeveloperMode));
    panel.cursor = panel.rows().len() - 1;
    assert_eq!(panel.key(KeyCode::Enter), InstallAction::Stay);
    assert!(!panel.confirming);
    panel.developer_mode = true;
    assert_eq!(panel.blocked(), Some(Blocked::NeedTrusted));
    panel.approve_trusted = true;
    assert_eq!(panel.blocked(), None);
    panel.key(KeyCode::Enter);
    assert!(panel.confirming);
    // 确认中按别的键：取消，不装。
    assert_eq!(panel.key(KeyCode::Char('n')), InstallAction::Stay);
    panel.key(KeyCode::Enter);
    assert_eq!(panel.key(KeyCode::Enter), InstallAction::Install);
    assert_eq!(panel.params()["developer_mode"], json!(true));
}

fn channels() -> Channels {
    Channels::parse(&json!({
        "enabled": true,
        "connector": {"running": true, "state": "connected", "error_code": ""},
        "accounts": [
            {"account_id": "a1", "provider": "p1", "enabled": true, "permission": "read-only",
             "secret_present": true, "qr_login": true, "inbound_status": ["E1", 3]},
            {"account_id": "a2", "provider": "p2", "enabled": false, "secret_present": false},
            {"provider": "p3"},
        ],
        "providers": [{"provider": "p1", "qr_login": true}, {"provider": "p2"}, {}],
    }))
}

#[test]
fn channel_list_parses_accounts_providers_and_connector() {
    let c = channels();
    assert!(c.enabled && c.connector.running);
    assert_eq!(c.connector.state, "connected");
    assert_eq!(c.accounts.len(), 2);
    assert_eq!(c.accounts[0].inbound, vec!["E1".to_owned()]);
    let expected = vec![
        Provider {
            slug: "p1".into(),
            qr_login: true,
        },
        Provider {
            slug: "p2".into(),
            qr_login: false,
        },
    ];
    assert_eq!(c.providers, expected);
}

#[test]
fn overview_and_peers_parse_wire_names() {
    let rows = parse_overview(&json!({"platforms": [{
        "platform": "x", "category": "chat", "available": true, "readFailed": true,
        "identities": [{"displayName": "Me"}], "bindings": [{}, {}],
    }]}));
    assert_eq!(rows[0].identities, vec!["Me".to_owned()]);
    assert_eq!(rows[0].bindings, 2);
    assert!(rows[0].read_failed && rows[0].available);
    let peers = parse_peers(&json!({"peers": [
        {"provider": "p1", "account_id": "a1", "peer_id": "u1", "peer_type": "user", "attempts": 3},
        {"peer_id": ""},
    ]}));
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0].attempts, 3);
}

#[test]
fn qr_modules_must_be_a_non_empty_square() {
    assert!(parse_modules(&json!([])).is_none());
    assert!(parse_modules(&json!([[true, false]])).is_none());
    assert!(parse_modules(&json!("x")).is_none());
    let square = parse_modules(&json!([[true, false], [false, true]]));
    assert_eq!(square.map(|m| m.len()), Some(2));
}
