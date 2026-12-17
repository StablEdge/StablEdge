use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::json;

use super::mcp_form::split_args;
use super::texts::{log_lines, probe_lines, test_lines};
use super::*;
use crate::protocol::manage::{actions, kinds, McpConfig, Secret};

fn item(kind: &str, id: &str, acts: &[&str]) -> Item {
    Item {
        kind: kind.to_owned(),
        id: id.to_owned(),
        name: format!("{id}-name"),
        actions: acts.iter().map(|a| (*a).to_owned()).collect(),
        ..Item::default()
    }
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn typed(panel: &mut ManagePanel, text: &str) {
    for c in text.chars() {
        panel.key(key(KeyCode::Char(c)));
    }
}

#[test]
fn rows_list_only_the_tab_kind_and_new_needs_config() {
    let items = vec![
        item(kinds::SKILL, "a", &[]),
        item(kinds::MCP, "b", &[]),
        item(kinds::MCP, "c", &[]),
    ];
    let panel = ManagePanel::new(Tab::Mcp, items.clone(), true);
    assert_eq!(panel.rows(), vec![Row::NewMcp, Row::Item(1), Row::Item(2)]);
    assert_eq!(panel.count(Tab::Mcp), 2);
    assert_eq!(panel.count(Tab::More), 0);
    let panel = ManagePanel::new(Tab::Mcp, items, false);
    assert_eq!(panel.rows(), vec![Row::Item(1), Row::Item(2)]);
}

#[test]
fn jump_rows_follow_the_command_table() {
    let panel = ManagePanel::new(Tab::Plugins, vec![item(kinds::PLUGIN, "p", &[])], true);
    assert_eq!(
        panel.rows(),
        vec![
            Row::Jump(Jump::PluginManage),
            Row::Jump(Jump::PluginInstall),
            Row::Item(0)
        ]
    );
    // 「更多」只列命令表里认得的（别的支没合进来时一行都没有）。
    let more = ManagePanel::new(Tab::More, Vec::new(), true).rows();
    for jump in tabs::MORE_JUMPS {
        let known = jump
            .command()
            .is_some_and(|c| crate::commands::find(c).is_some());
        assert_eq!(more.contains(&Row::Jump(jump)), known, "{jump:?}");
    }
    assert!(Jump::PluginManage.shown() && Jump::PluginInstall.shown());
}

#[test]
fn focus_matches_id_or_name() {
    let items = vec![item(kinds::CLI, "x", &[]), item(kinds::CLI, "y", &[])];
    let mut panel = ManagePanel::new(Tab::Cli, items, true);
    assert!(panel.focus_id("y"));
    assert_eq!(panel.item().map(|i| i.id.as_str()), Some("y"));
    assert!(panel.focus_id("x-name"));
    assert_eq!(panel.cursor, 0);
    assert!(!panel.focus_id("nope"));
}

#[test]
fn set_items_follows_the_item_and_clamps() {
    let three = vec![
        item(kinds::SKILL, "a", &[]),
        item(kinds::SKILL, "b", &[actions::ENABLE, actions::DELETE]),
        item(kinds::SKILL, "c", &[]),
    ];
    let mut panel = ManagePanel::new(Tab::Skills, three, true);
    panel.cursor = 1;
    panel.action = 1;
    panel.set_items(vec![
        item(kinds::SKILL, "b", &[actions::ENABLE, actions::DELETE]),
        item(kinds::SKILL, "a", &[]),
    ]);
    assert_eq!((panel.cursor, panel.action), (0, 1));
    panel.cursor = 1;
    panel.set_items(vec![item(kinds::SKILL, "z", &[])]);
    assert_eq!((panel.cursor, panel.action), (0, 0));
}

#[test]
fn delete_asks_first() {
    let items = vec![item(kinds::MCP, "m", &[actions::DELETE])];
    let mut panel = ManagePanel::new(Tab::Mcp, items, false);
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Stay));
    assert!(matches!(panel.view, View::Confirm(Confirm::Delete { .. })));
    assert!(matches!(
        panel.key(key(KeyCode::Char('n'))),
        PanelAction::Stay
    ));
    assert!(matches!(panel.view, View::List));
    panel.key(key(KeyCode::Enter));
    match panel.key(key(KeyCode::Char('y'))) {
        PanelAction::Confirmed(Confirm::Delete { id, .. }) => assert_eq!(id, "m"),
        _ => panic!("expected a confirmed delete"),
    }
}

#[test]
fn space_toggles_without_moving_to_the_action() {
    let items = vec![item(
        kinds::SKILL,
        "s",
        &[actions::DETAIL, actions::DISABLE],
    )];
    let mut panel = ManagePanel::new(Tab::Skills, items, true);
    match panel.key(key(KeyCode::Char(' '))) {
        PanelAction::Run { action, .. } => assert_eq!(action, actions::DISABLE),
        _ => panic!("expected a toggle"),
    }
}

#[test]
fn read_only_plugin_jumps_and_install_asks_for_a_path() {
    let items = vec![item(kinds::PLUGIN, "p", &[])];
    let mut panel = ManagePanel::new(Tab::Plugins, items, true);
    panel.cursor = 2;
    assert!(matches!(
        panel.key(key(KeyCode::Enter)),
        PanelAction::Jump(Jump::PluginManage)
    ));
    panel.cursor = 1;
    panel.key(key(KeyCode::Enter));
    assert!(matches!(panel.view, View::InstallPath(_)));
    assert!(panel.paste("pkg"));
    typed(&mut panel, " 1");
    match panel.key(key(KeyCode::Enter)) {
        PanelAction::Install(path) => assert_eq!(path, "pkg 1"),
        _ => panic!("expected install"),
    }
    panel.key(key(KeyCode::Esc));
    assert!(matches!(panel.view, View::List));
}

#[test]
fn args_round_trip() {
    let args = split_args(r#"-y "a b" c "#);
    assert_eq!(args, ["-y", "a b", "c"]);
    assert_eq!(join_args(&args), r#"-y "a b" c"#);
    let odd = vec![String::new(), "x".to_owned()];
    assert_eq!(split_args(&join_args(&odd)), odd);
}

#[test]
fn form_requires_fields_and_sends_only_visible_ones() {
    let mut form = McpForm::new(None, &McpConfig::default());
    assert_eq!(form.config(), Err(FIELDS[0].1));
    form.values[0] = "srv".to_owned();
    assert_eq!(form.config(), Err(FIELDS[2].1));
    form.values[2] = "node".to_owned();
    form.values[3] = r#"main.js "a b""#.to_owned();
    form.values[5] = "https://example.invalid/mcp".to_owned();
    let config = form.config().expect("stdio config");
    assert_eq!(config["args"], json!(["main.js", "a b"]));
    assert!(config.get("url").is_none());
    form.values[F_TRANSPORT] = "http".to_owned();
    let config = form.config().expect("http config");
    assert!(config.get("command").is_none() && config.get("args").is_none());
    assert_eq!(config["url"], "https://example.invalid/mcp");
    // 回车时必填没填：错误留在表单里。
    form.values[0].clear();
    assert!(form.key(&key(KeyCode::Enter)).is_none());
    assert!(form.error.is_some());
}

#[test]
fn secret_delete_needs_a_second_key() {
    let secrets = vec![
        Secret {
            key: "TOKEN".to_owned(),
            name: String::new(),
            set: true,
        },
        Secret {
            key: "OTHER".to_owned(),
            name: "Other".to_owned(),
            set: false,
        },
    ];
    assert_eq!(secret_label(&secrets[0]), "TOKEN");
    assert_eq!(secret_label(&secrets[1]), "Other");
    let mut panel = ManagePanel::new(Tab::Mcp, Vec::new(), true);
    panel.view = View::Secrets(SecretsView::new("m".into(), "M".into(), secrets));
    panel.key(key(KeyCode::Char('d')));
    assert!(matches!(
        panel.key(key(KeyCode::Char('n'))),
        PanelAction::Stay
    ));
    panel.key(key(KeyCode::Char('d')));
    match panel.key(key(KeyCode::Char('y'))) {
        PanelAction::SecretDelete { key, .. } => assert_eq!(key, "TOKEN"),
        _ => panic!("expected delete"),
    }
    // 没设过的不用删。
    panel.key(key(KeyCode::Down));
    panel.key(key(KeyCode::Char('d')));
    assert!(matches!(
        panel.key(key(KeyCode::Char('y'))),
        PanelAction::Stay
    ));
    // 填值：回车开输入，再回车交出去。
    panel.key(key(KeyCode::Enter));
    typed(&mut panel, "v");
    match panel.key(key(KeyCode::Enter)) {
        PanelAction::SecretSet { key, value, .. } => {
            assert_eq!(key, "OTHER");
            assert_eq!(value.as_str(), "v");
        }
        _ => panic!("expected set"),
    }
}

#[test]
fn command_visibility_and_tabs() {
    assert_eq!(command_visible("threads"), None);
    assert_eq!(command_visible(COMMAND), Some(available()));
    assert_eq!(Tab::Skills.step(true), Tab::Plugins);
    assert_eq!(Tab::Skills.step(false), Tab::More);
    assert_eq!(Tab::parse("mcp"), Some(Tab::Mcp));
    assert_eq!(Tab::parse(ARG_PLUGINS), None);
    assert_eq!(Tab::of_kind(kinds::CLI), Some(Tab::Cli));
    assert_eq!(Tab::of_kind("pack"), None);
}

#[test]
fn text_view_closes_and_confirm_names() {
    let mut panel = ManagePanel::new(Tab::Cli, Vec::new(), true);
    panel.view = View::Text {
        title: String::new(),
        lines: vec!["a".into(), "b".into()],
        scroll: 0,
    };
    panel.key(key(KeyCode::Down));
    assert!(matches!(panel.view, View::Text { scroll: 1, .. }));
    panel.key(key(KeyCode::Esc));
    assert!(matches!(panel.view, View::List));
    let trust = Confirm::Trust {
        id: "i".into(),
        name: "N".into(),
        fingerprint: String::new(),
        command: String::new(),
        dangers: Vec::new(),
    };
    assert_eq!(confirm_name(&trust), "N");
}

#[test]
fn probe_and_test_texts() {
    let cli = item(kinds::CLI, "tool", &[]);
    let found =
        json!({"probe": {"found": true, "path": "/bin/tool", "exit_code": 0, "stdout_head": "v1"}});
    let lines = probe_lines(&cli, &found);
    assert!(lines.iter().any(|l| l.contains("/bin/tool")));
    assert!(lines.iter().any(|l| l == "  v1"));
    assert_eq!(
        probe_lines(&cli, &json!({"probe": {"found": false}})).len(),
        1
    );
    assert_eq!(
        probe_lines(&cli, &json!({"probe": {"on_demand": true}})).len(),
        1
    );
    let ok = json!({"ok": true, "elapsed_ms": 12, "tool_count": 3});
    assert_eq!(test_lines(&ok).len(), 1);
    let failed = json!({"ok": false, "error": {"code": "X", "message": "boom"}});
    assert!(test_lines(&failed)[0].contains("boom"));
    assert_eq!(log_lines(&json!({"lines": []})).len(), 1);
    assert_eq!(log_lines(&json!({"lines": ["a", "b"]})), ["a", "b"]);
}
