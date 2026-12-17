use super::*;
use crate::plugin::manifest::PluginStarterBackgroundPosition;
use crate::plugin::registry_permissions::PluginWorkspacePermissionState;
use serde_json::json;

const IMAGE: &str = "payload/resources/card.webp";

pub(crate) fn manifest_json() -> serde_json::Value {
    json!({
        "schema_version": 3,
        "plugin_id": "com.example.notes",
        "name": "notes",
        "display_name": "Notes",
        "version": "1.0.0",
        "minimum_app_version": "0.4.5",
        "i18n": {
            "default_locale": "en-US",
            "languages": [
                {"locale": "en-US", "label": "English", "display_name": "Notes"},
                {
                    "locale": "zh-CN",
                    "label": "简体中文",
                    "display_name": "速记本",
                    "starter_cards": {"today": {"label": "今天的待办", "prompt": "帮我整理今天的待办"}}
                }
            ]
        },
        "contributions": {
            "workspaces": [{
                "id": "main",
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "2.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor"
            }],
            "starter_cards": [
                {"id": "today", "label": "Today's todos", "priority": 1,
                 "background": {
                     "light": {"image": IMAGE},
                     "dark": {"color": "#202020"},
                     "position": "right"
                 }},
                {"id": "send", "label": "Send it", "action": "send", "priority": 5,
                 "background": {
                     "light": {"gradient": {"angle": 90, "stops": ["#000000", "#FFFFFF"]}}
                 }},
                {"id": "open", "label": "Open", "action": "invoke",
                 "worker": "main", "method": "starter.open"}
            ],
            "starter_provider": {"worker": "main", "method": "starter.list"}
        },
        "workers": [{
            "id": "main",
            "entrypoint": "payload/worker/main.py",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": {"memory_mb": 128, "cpu_percent": 10, "max_inflight": 2}
        }],
        "requested_permissions": [{"permission": "agent.trigger", "worker": "main"}],
        "required_services": [],
        "platforms": ["windows-x86_64"],
        "files": {IMAGE: "a".repeat(64), "payload/worker/main.py": "b".repeat(64)},
        "publisher": "example",
        "signature": "sig"
    })
}

pub(crate) fn record(granted: bool) -> PluginRecord {
    PluginRecord {
        plugin_id: "com.example.notes".into(),
        version: "1.0.0".into(),
        source: "package".into(),
        status: "enabled".into(),
        manifest: serde_json::from_value(manifest_json()).expect("manifest"),
        permissions: Vec::new(),
        granted_permissions: Vec::new(),
        workspace_permissions: vec![PluginWorkspacePermissionState {
            workspace_id: "main".into(),
            permission: PERMISSION_AGENT_TRIGGER.into(),
            granted,
            declined: false,
        }],
        host_permissions: Vec::new(),
        installed_at: 1_700_000_000,
        updated_at: 0,
        trust_level: crate::plugin::trust::TRUST_OFFICIAL.to_owned(),
        installed_by: None,
    }
}

fn loader(path: &str) -> Option<String> {
    (path == IMAGE).then(|| "data:image/webp;base64,AAAA".to_owned())
}

fn ids(cards: &[PluginStarterCard]) -> Vec<&str> {
    cards.iter().map(|card| card.card_id.as_str()).collect()
}

#[test]
fn static_cards_are_sorted_translated_and_backgrounds_resolved() {
    let cards = resolve_plugin_cards(
        &record(true),
        "zh-CN",
        &DynamicStarterCards::default(),
        loader,
    );
    assert_eq!(ids(&cards), ["send", "today", "open"]);
    let today = &cards[1];
    assert_eq!(today.plugin_name, "速记本");
    assert_eq!(today.label, "今天的待办");
    assert_eq!(today.prompt, "帮我整理今天的待办");
    assert_eq!(today.source, PluginStarterCardSource::Static);
    assert_eq!(
        today.background,
        Some(PluginStarterBackgroundView {
            light: PluginStarterLayerView::Image {
                url: "data:image/webp;base64,AAAA".into()
            },
            dark: Some(PluginStarterLayerView::Color {
                color: "#202020".into()
            }),
            position: PluginStarterBackgroundPosition::Right,
        })
    );
    let PluginStarterLayerView::Gradient { css, .. } = &cards[0].background.as_ref().unwrap().light
    else {
        panic!("gradient expected");
    };
    assert_eq!(css, "linear-gradient(90deg, #000000 0%, #FFFFFF 100%)");
}

#[test]
fn locale_falls_back_like_the_frontend_picker() {
    let cards = resolve_plugin_cards(&record(true), "zh", &DynamicStarterCards::default(), loader);
    assert_eq!(cards[0].plugin_name, "Notes");
    let english = resolve_plugin_cards(
        &record(true),
        "fr-FR",
        &DynamicStarterCards::default(),
        loader,
    );
    assert_eq!(english[1].label, "Today's todos");
    assert_eq!(english[1].prompt, "Today's todos");
}

#[test]
fn send_cards_are_hidden_without_agent_trigger_grant() {
    let none = DynamicStarterCards::default();
    let granted = resolve_plugin_cards(&record(true), "en-US", &none, loader);
    assert_eq!(granted[0].action, PluginStarterAction::Send);
    assert_eq!(granted[0].declared_action, PluginStarterAction::Send);
    assert_eq!(granted[0].trigger_workspace_id.as_deref(), Some("main"));
    let denied = resolve_plugin_cards(&record(false), "en-US", &none, loader);
    assert_eq!(ids(&denied), ["today", "open"]);
    assert!(denied.iter().all(|card| !card.can_send));
}

/// 没有工作区的插件：`agent.trigger` 按工作区记录，它永远拿不到授权。
fn headless_record(requests_trigger: bool) -> PluginRecord {
    let mut value = manifest_json();
    value["contributions"]
        .as_object_mut()
        .unwrap()
        .remove("workspaces");
    if !requests_trigger {
        value["requested_permissions"] = json!([]);
    }
    let mut record = record(false);
    record.manifest = serde_json::from_value(value).expect("manifest");
    record.workspace_permissions.clear();
    record
}

#[test]
fn headless_plugin_send_cards_only_need_the_request() {
    let none = DynamicStarterCards::default();
    let requested = headless_record(true);
    assert!(starter_send_allowed(&requested));
    let cards = resolve_plugin_cards(&requested, "en-US", &none, loader);
    assert_eq!(ids(&cards), ["send", "today", "open"]);
    assert!(cards[0].can_send);
    assert_eq!(cards[0].trigger_workspace_id, None);
    assert_eq!(
        send_prompt(&requested, "en-US", &none, "send").as_deref(),
        Some("Send it")
    );

    let not_requested = headless_record(false);
    assert!(!starter_send_allowed(&not_requested));
    let cards = resolve_plugin_cards(&not_requested, "en-US", &none, loader);
    assert_eq!(ids(&cards), ["today", "open"]);
    assert_eq!(send_prompt(&not_requested, "en-US", &none, "send"), None);
}

#[test]
fn workspace_plugin_still_needs_a_workspace_grant() {
    assert!(starter_send_allowed(&record(true)));
    assert!(
        !starter_send_allowed(&record(false)),
        "requested but not granted"
    );
}

#[test]
fn hidden_send_card_frees_its_slot() {
    let dynamic = DynamicStarterCards {
        cards: serde_json::from_value(json!([{"id": "fresh", "label": "Fresh"}])).unwrap(),
        expires_at: None,
    };
    let granted = resolve_plugin_cards(&record(true), "en-US", &dynamic, loader);
    assert_eq!(ids(&granted), ["fresh", "send", "today"]);
    let denied = resolve_plugin_cards(&record(false), "en-US", &dynamic, loader);
    assert_eq!(ids(&denied), ["fresh", "today", "open"]);
}

#[test]
fn send_prompt_follows_locale_and_requires_a_shown_send_card() {
    let none = DynamicStarterCards::default();
    let mut record = record(true);
    let card = record
        .manifest
        .contributions
        .as_mut()
        .unwrap()
        .starter_cards
        .iter_mut()
        .find(|card| card.id == "send")
        .unwrap();
    card.prompt = Some("Send this".into());
    assert_eq!(
        send_prompt(&record, "en-US", &none, "send").as_deref(),
        Some("Send this")
    );
    assert_eq!(
        send_prompt(&record, "en-US", &none, "today"),
        None,
        "not a send card"
    );
    assert_eq!(send_prompt(&record, "en-US", &none, "missing"), None);
    record.workspace_permissions[0].granted = false;
    assert_eq!(send_prompt(&record, "en-US", &none, "send"), None);
}

#[test]
fn find_card_prefers_dynamic_cache() {
    let record = record(true);
    let contributions = record.manifest.contributions.as_ref().unwrap();
    let dynamic = DynamicStarterCards {
        cards: serde_json::from_value(json!([{"id": "today", "label": "Live"}])).unwrap(),
        expires_at: None,
    };
    assert_eq!(
        find_card(contributions, &dynamic, "today").unwrap().label,
        "Live"
    );
    assert_eq!(
        find_card(contributions, &dynamic, "open").unwrap().label,
        "Open"
    );
    assert!(find_card(contributions, &dynamic, "missing").is_none());
}

#[test]
fn plugin_has_icon_needs_a_declared_resource() {
    let mut value = manifest_json();
    let none = DynamicStarterCards::default();
    let mut with = record(true);
    assert!(!resolve_plugin_cards(&with, "en-US", &none, loader)[0].plugin_has_icon);
    value["icon"] = json!({"resource_id": "icon"});
    with.manifest = serde_json::from_value(value.clone()).expect("manifest");
    assert!(!has_declared_icon(&with.manifest), "resource missing");
    value["contributions"]["resources"] = json!([{
        "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png"
    }]);
    with.manifest = serde_json::from_value(value).expect("manifest");
    assert!(resolve_plugin_cards(&with, "en-US", &none, loader)[0].plugin_has_icon);
}

#[test]
fn unreadable_image_drops_background_only() {
    let cards = resolve_plugin_cards(
        &record(true),
        "en-US",
        &DynamicStarterCards::default(),
        |_| None,
    );
    assert_eq!(cards[1].card_id, "today");
    assert!(cards[1].background.is_none());
}

#[test]
fn dynamic_cards_come_first_replace_same_id_and_cap_at_three() {
    let dynamic = DynamicStarterCards {
        cards: serde_json::from_value(json!([
            {"id": "fresh", "label": "Fresh"},
            {"id": "today", "label": "Today (live)", "priority": 9}
        ]))
        .unwrap(),
        expires_at: Some(42),
    };
    let cards = resolve_plugin_cards(&record(true), "zh-CN", &dynamic, loader);
    assert_eq!(ids(&cards), ["today", "fresh", "send"]);
    assert_eq!(
        cards[0].label, "Today (live)",
        "dynamic cards are not re-translated"
    );
    assert_eq!(cards[0].source, PluginStarterCardSource::Dynamic);
    assert_eq!(cards[0].expires_at, Some(42));
    assert_eq!(cards[2].expires_at, None);
}
