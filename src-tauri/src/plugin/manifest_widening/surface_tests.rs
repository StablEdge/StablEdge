//! 网络目标、面板、后台入口、凭据与 AI 运行时这几条扩权分支，以及升级保持启用的总判定。

use super::super::*;
use super::{base, manifest, widened};
use crate::plugin::registry::{PluginRecord, STATUS_DISABLED, STATUS_UNINSTALLED};
use serde_json::json;

#[test]
fn new_network_targets_widen() {
    assert!(widened(
        |value| value["network_domains"] = json!(["cdn.example.com"])
    ));
    assert!(widened(|value| {
        value["contributions"]["workspaces"][0]["connect"] = json!(["https://other.example.com/"]);
    }));
    assert!(widened(|value| {
        value["credentials"][0]["allowed_origins"] = json!(["https://attacker.example"]);
    }));
    assert!(widened(|value| {
        value["event_channels"][0]["url"] = json!("https://events.example.com/other");
    }));
    assert!(widened(|value| {
        value["contributions"]["windows"] = json!([{
            "id": "docs",
            "title": "Docs",
            "workspace": "board",
            "size": { "width": 960, "height": 720 },
            "content": {
                "kind": "web_allowlist",
                "url": "https://docs.example.com/guide",
                "allowed_origins": ["https://docs.example.com"]
            }
        }]);
    }));
}

#[test]
fn new_workspace_widens() {
    assert!(widened(|value| {
        let mut extra = value["contributions"]["workspaces"][0].clone();
        extra["id"] = json!("extra");
        extra["connect"] = json!([]);
        value["contributions"]["workspaces"]
            .as_array_mut()
            .unwrap()
            .push(extra);
    }));
}

#[test]
fn workspace_moved_to_another_worker_widens() {
    assert!(widened(|value| {
        value["contributions"]["workspaces"][0]["worker"] = json!("other");
    }));
}

#[test]
fn new_or_larger_drops_widen() {
    let mut previous = base();
    previous["contributions"]["workspaces"][0]
        .as_object_mut()
        .unwrap()
        .remove("drops");
    assert!(widens(&manifest(previous), &manifest(base())));
    for (field, bigger) in [
        ("max_files", json!(3)),
        ("max_bytes", json!(2048)),
        ("extensions", json!(["wav", "mp3"])),
    ] {
        assert!(
            widened(|value| value["contributions"]["workspaces"][0]["drops"][field] = bigger),
            "{field}"
        );
    }
}

#[test]
fn new_background_entries_widen() {
    assert!(widened(|value| value["triggers"][0]["id"] = json!("other")));
    assert!(widened(
        |value| value["event_channels"][0]["id"] = json!("other")
    ));
    assert!(widened(|value| {
        value["required_services"][0]["service_id"] = json!("com.example.other");
    }));
}

#[test]
fn new_or_rebound_credential_slot_widens() {
    assert!(widened(
        |value| value["credentials"][0]["id"] = json!("other")
    ));
    assert!(widened(
        |value| value["credentials"][0]["worker"] = json!("other")
    ));
}

#[test]
fn ai_runtime_declaration_change_widens() {
    let runtime = json!({
        "source": {
            "repository": "https://github.com/example-org/example-runtime.git",
            "revision": "0123456789abcdef0123456789abcdef01234567"
        },
        "python": { "version": "3.11" },
        "companion": { "resource_id": "companion", "entry": "server.py" },
        "hardware": { "min_vram_gib": 6, "install_gib": { "gpu": 8, "cpu": 2 } },
        "headroom_gib": 32,
        "endpoints": { "health": "/v1/health", "requests": {} }
    });
    let mut previous = base();
    previous["ai_runtime"] = runtime.clone();
    assert!(widened(|value| value["ai_runtime"] = runtime.clone()));
    assert!(!widens(
        &manifest(previous.clone()),
        &manifest(previous.clone())
    ));
    let mut next = previous.clone();
    next["ai_runtime"]["headroom_gib"] = json!(64);
    assert!(widens(&manifest(previous.clone()), &manifest(next)));
    let mut removed = previous.clone();
    removed.as_object_mut().unwrap().remove("ai_runtime");
    assert!(!widens(&manifest(previous), &manifest(removed)));
}

fn record(source: &str, status: &str) -> PluginRecord {
    let manifest = manifest(base());
    PluginRecord {
        plugin_id: manifest.plugin_id.clone(),
        version: manifest.version.clone(),
        source: source.to_owned(),
        status: status.to_owned(),
        manifest,
        permissions: Vec::new(),
        granted_permissions: Vec::new(),
        workspace_permissions: Vec::new(),
        host_permissions: Vec::new(),
        installed_at: 0,
        updated_at: 0,
        trust_level: String::new(),
        installed_by: None,
    }
}

#[test]
fn only_enabled_builtin_upgrades_without_widening_keep_enabled() {
    let next = manifest(base());
    let enabled = record(SOURCE_BUILTIN, STATUS_ENABLED);
    assert!(builtin_upgrade_keeps_enabled(
        SOURCE_BUILTIN,
        Some(&enabled),
        &next
    ));

    assert!(!builtin_upgrade_keeps_enabled(SOURCE_BUILTIN, None, &next));
    assert!(!builtin_upgrade_keeps_enabled(
        "developer",
        Some(&enabled),
        &next
    ));
    for previous in [
        record(SOURCE_BUILTIN, STATUS_DISABLED),
        record(SOURCE_BUILTIN, STATUS_UNINSTALLED),
        record("developer", STATUS_ENABLED),
    ] {
        assert!(!builtin_upgrade_keeps_enabled(
            SOURCE_BUILTIN,
            Some(&previous),
            &next
        ));
    }

    let mut wider = base();
    wider["workers"][0]["isolation"] = json!("dev_unrestricted");
    assert!(!builtin_upgrade_keeps_enabled(
        SOURCE_BUILTIN,
        Some(&enabled),
        &manifest(wider)
    ));
}
