//! 记忆与规则面板（支8b）：线上字面值钉住宿主、能力位、按键 → 发什么请求（带 revision / 哈希、
//! 删除先确认、范围与项目）、推送重拉的判断、App 入口。

use std::sync::mpsc;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::*;
use crate::app::{App, Overlay, Screen};
use crate::bridge::Fallback;
use crate::i18n::t;
use crate::protocol::memory::{codes, methods as m};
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
const ALL_CAPS: [&str; 3] = [
    "memory.manage",
    "project_rules.write",
    "sandbox_network.write",
];

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = host(capabilities);
    app
}

fn called(action: Action) -> (&'static str, Value) {
    match action {
        Action::Call(request) => (request.method, request.params),
        _ => panic!("expected a call"),
    }
}

fn type_text(panel: &mut MemoryPanel, text: &str) {
    for c in text.chars() {
        assert!(matches!(panel.key(KeyCode::Char(c)), Action::Stay));
    }
}

fn memory_item(kind: &str, workspace: Option<&str>) -> Value {
    json!({
        "entry": {
            "id": "mem-1", "scope": if workspace.is_some() { "project" } else { "user" },
            "kind": kind, "workspace_uuid": workspace, "title": "", "text": "old",
            "tags": ["a", "b"],
        },
        "revision": 7,
    })
}

fn memory_panel(item: Value) -> MemoryPanel {
    let project = Some(("ws-1".to_owned(), "Proj".to_owned()));
    let mut panel = MemoryPanel::new(project, vec![("ws-1".to_owned(), "Proj".to_owned())]);
    panel.fill(Ok(json!({ "items": [item], "total": 1 })));
    panel
}

#[test]
fn wire_literals_match_the_host() {
    let methods = [
        (m::MEMORY_LIST, "memory.list"),
        (m::MEMORY_CREATE, "memory.create"),
        (m::MEMORY_UPDATE, "memory.update"),
        (m::MEMORY_DELETE, "memory.delete"),
        (m::THREAD_MEMORY_LIST, "thread_memory.list"),
        (m::THREAD_MEMORY_UPDATE, "thread_memory.update"),
        (m::THREAD_MEMORY_DELETE, "thread_memory.delete"),
        (m::PROJECT_RULES_LIST, "project_rules.list"),
        (m::PROJECT_RULES_READ, "project_rules.read"),
        (m::PROJECT_RULES_WRITE, "project_rules.write"),
        (m::SANDBOX_NETWORK_STATUS, "sandbox_network.status"),
        (m::SANDBOX_NETWORK_CONFIGURE, "sandbox_network.configure"),
    ];
    for (ours, host) in methods {
        assert_eq!(ours, host);
    }
    assert_eq!(events::THREAD_MEMORY_CHANGED, "thread_memory_changed");
    assert_eq!(events::SETTINGS_CHANGED, "settings_changed");
    assert_eq!(
        [
            capabilities::MEMORY,
            capabilities::PROJECT_RULES,
            capabilities::SANDBOX_NETWORK
        ],
        ALL_CAPS
    );
    let pinned = [
        (
            codes::SANDBOX_NETWORK_UNSUPPORTED,
            "TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED",
        ),
        (codes::MEMORY_REVISION_CONFLICT, "MEMORY_REVISION_CONFLICT"),
        (codes::PROJECT_RULES_CONFLICT, "PROJECT_RULES_CONFLICT"),
    ];
    for (ours, host) in pinned {
        assert_eq!(ours, host);
    }
}

#[test]
fn commands_need_listed_capabilities() {
    assert_eq!(flags(&HostInfo::parse(&json!({}))), [false; 3]);
    assert_eq!(flags(&host(json!(["memory.manage"]))), [true, false, false]);
    assert_eq!(flags(&host(json!(ALL_CAPS))), [true; 3]);
}

#[test]
fn list_params_follow_scope_and_keyword() {
    let mut panel = memory_panel(memory_item("deep", None));
    assert!(panel.load().1.get("scope").is_none());
    assert!(matches!(panel.key(KeyCode::Tab), Action::Reload));
    assert_eq!(panel.load().1["scope"], "user");
    assert!(matches!(panel.key(KeyCode::Tab), Action::Reload));
    let (_, params) = panel.load();
    assert_eq!(params["scope"], "project");
    assert_eq!(params["workspace_uuid"], "ws-1");
    assert!(matches!(panel.key(KeyCode::Char('/')), Action::Stay));
    type_text(&mut panel, " rust ");
    assert!(matches!(panel.key(KeyCode::Enter), Action::Reload));
    assert_eq!(panel.load().1["keyword"], "rust");
}

#[test]
fn edit_keeps_revision_tags_and_project() {
    let mut panel = memory_panel(memory_item("experience", Some("ws-1")));
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    type_text(&mut panel, "er");
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::MEMORY_UPDATE);
    assert_eq!(params["text"], "older");
    assert_eq!(params["expected_revision"], 7);
    assert_eq!(params["tags"], json!(["a", "b"]));
    assert_eq!(params["workspace_uuid"], "ws-1");
    assert_eq!(params["kind"], "experience");
}

#[test]
fn delete_asks_first_and_carries_confirm() {
    let mut panel = memory_panel(memory_item("deep", None));
    assert!(matches!(panel.key(KeyCode::Char('d')), Action::Stay));
    assert!(panel.confirm.is_some());
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::MEMORY_DELETE);
    assert_eq!(params["confirm"], true);
    assert_eq!(params["expected_revision"], 7);
    assert!(params.get("workspace_uuid").is_none());
    panel.key(KeyCode::Char('d'));
    assert!(matches!(panel.key(KeyCode::Esc), Action::Stay));
    assert!(panel.confirm.is_none());
}

#[test]
fn demoting_asks_for_a_title_and_promoting_does_not() {
    let mut panel = memory_panel(memory_item("deep", None));
    assert!(matches!(panel.key(KeyCode::Char('k')), Action::Stay));
    let (_, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(params["kind"], "experience");
    assert_eq!(params["title"], "old");
    let mut panel = memory_panel(memory_item("experience", None));
    let (_, params) = called(panel.key(KeyCode::Char('k')));
    assert_eq!(params["kind"], "deep");
    assert!(params.get("title").is_none());
}

#[test]
fn new_memory_lands_in_the_project_only_on_the_project_tab() {
    let mut panel = memory_panel(memory_item("deep", None));
    panel.key(KeyCode::Char('n'));
    type_text(&mut panel, "fact");
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::MEMORY_CREATE);
    assert_eq!(params["scope"], "user");
    assert_eq!(params["kind"], "experience");
    panel.key(KeyCode::Tab);
    panel.key(KeyCode::Tab);
    panel.key(KeyCode::Char('n'));
    type_text(&mut panel, "fact");
    let (_, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(params["scope"], "project");
    assert_eq!(params["workspace_uuid"], "ws-1");
}

#[test]
fn thread_memory_update_and_delete_carry_thread_and_revision() {
    let mut panel = ThreadPanel::new("thread-1".to_owned());
    let item = json!({"id": "tm-1", "scope": "thread", "text": "x", "revision": 3});
    panel.fill(Ok(json!({ "items": [item] })));
    panel.key(KeyCode::Enter);
    panel.key(KeyCode::Char('y'));
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::THREAD_MEMORY_UPDATE);
    assert_eq!(
        params,
        json!({"thread_id": "thread-1", "id": "tm-1", "expected_revision": 3, "text": "xy"})
    );
    panel.key(KeyCode::Char('d'));
    let (method, params) = called(panel.key(KeyCode::Char('y')));
    assert_eq!(method, m::THREAD_MEMORY_DELETE);
    assert_eq!(params["confirm"], true);
}

fn rules_panel() -> RulesPanel {
    let mut panel = RulesPanel::new("ws-1".to_owned(), "Proj".to_owned());
    panel.fill(Ok(json!({
        "members": [{"memberId": "m1", "memberName": "root", "remote": false}],
        "files": [
            {"memberId": "m1", "relativePath": "AGENTS.md", "editable": true, "effective": true, "deprecated": false},
            {"memberId": "m1", "relativePath": "agent.md", "editable": false, "effective": false, "deprecated": true},
        ],
        "complete": false,
    })));
    panel
}

#[test]
fn rules_edit_only_editable_files_and_new_goes_to_agents_md() {
    let mut panel = rules_panel();
    let Action::EditRule(target) = panel.key(KeyCode::Enter) else {
        panic!("expected an edit");
    };
    assert_eq!(
        (
            target.workspace_uuid.as_str(),
            target.member_id.as_str(),
            target.relative_path.as_str()
        ),
        ("ws-1", "m1", "AGENTS.md")
    );
    panel.key(KeyCode::Down);
    assert!(
        matches!(panel.key(KeyCode::Enter), Action::Flash(text) if text == t("tui:rules.readonly"))
    );
    let Action::EditRule(target) = panel.key(KeyCode::Char('n')) else {
        panic!("expected a new file");
    };
    assert_eq!(target.relative_path, "AGENTS.md");
    let view = panel.view(THEME.glyphs());
    assert_eq!(
        view.banner.map(|(text, _)| text),
        Some(t("tui:rules.incomplete"))
    );
}

fn sandbox(status: Value) -> SandboxPanel {
    let mut panel = SandboxPanel::new();
    panel.fill(Ok(status));
    panel
}

#[test]
fn sandbox_offers_actions_by_state_and_confirms_first() {
    let installed = json!({"supported": true, "developmentMode": false, "installed": true, "healthy": false, "outdated": true});
    let mut panel = sandbox(installed);
    assert!(matches!(panel.key(KeyCode::Char('i')), Action::Stay));
    assert!(panel.confirm.is_none());
    assert!(matches!(panel.key(KeyCode::Char('r')), Action::Stay));
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::SANDBOX_NETWORK_CONFIGURE);
    assert_eq!(params, json!({"action": "repair", "confirm": true}));
    let mut missing = sandbox(json!({"supported": true, "installed": false}));
    missing.key(KeyCode::Char('i'));
    assert!(missing.confirm.is_some());
}

#[test]
fn unsupported_or_dev_sandbox_has_no_actions() {
    let mut panel = sandbox(json!({"supported": false, "installed": true}));
    for key in ['i', 'r', 'x'] {
        panel.key(KeyCode::Char(key));
        assert!(panel.confirm.is_none());
    }
    let view = panel.view(THEME.glyphs());
    assert_eq!(
        view.banner.map(|(text, _)| text),
        Some(t("tui:sandboxNet.unsupported"))
    );
    let mut dev = sandbox(json!({"supported": true, "developmentMode": true, "installed": true}));
    dev.key(KeyCode::Char('x'));
    assert!(dev.confirm.is_none());
}

#[test]
fn pushes_reload_only_the_matching_panel() {
    let rules = MemoryOverlay::Rules(RulesPanel::new("ws".to_owned(), String::new()));
    let changed = |section: &str| json!({"section": section, "fields": [], "initiator": "desktop"});
    assert!(rules.wants(events::SETTINGS_CHANGED, &changed("project_rules")));
    assert!(!rules.wants(events::SETTINGS_CHANGED, &changed("memory")));
    let thread = MemoryOverlay::Thread(ThreadPanel::new("thread-1".to_owned()));
    assert!(thread.wants(
        events::THREAD_MEMORY_CHANGED,
        &json!({"thread_id": "thread-1"})
    ));
    assert!(!thread.wants(
        events::THREAD_MEMORY_CHANGED,
        &json!({"thread_id": "thread-2"})
    ));
    assert!(thread.wants(events::THREAD_MEMORY_CHANGED, &json!({})));
    assert!(!thread.wants(events::SETTINGS_CHANGED, &changed("memory")));
}

fn flashed(app: &App) -> Option<String> {
    app.flash.as_ref().map(|(text, _)| text.clone())
}

#[test]
fn commands_say_unavailable_without_the_capability() {
    let mut app = chat_app(json!([]));
    app.memory_command(MEMORY, "");
    assert!(app.overlay.is_none());
    assert_eq!(flashed(&app), Some(t("tui:memory.unavailable")));
    let mut app = chat_app(json!(ALL_CAPS));
    app.memory_command(MEMORY, THREAD_ARG);
    assert_eq!(flashed(&app), Some(t("tui:memory.noThread")));
    app.memory_command(RULES, "nowhere");
    assert_eq!(flashed(&app), Some(t("tui:rules.noProject")));
}

#[test]
fn panels_open_even_when_the_first_load_fails() {
    let mut app = chat_app(json!(ALL_CAPS));
    app.memory_command(SANDBOX_NET, "");
    let Some(Overlay::Memory(panel)) = &app.overlay else {
        panic!("expected the panel");
    };
    let MemoryOverlay::Sandbox(panel) = panel.as_ref() else {
        panic!("expected the sandbox panel");
    };
    assert!(panel.error.is_some());
}
