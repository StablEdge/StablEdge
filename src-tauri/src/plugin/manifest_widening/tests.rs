use super::*;
use serde_json::{json, Value};

#[path = "surface_tests.rs"]
mod surface_tests;

pub(super) fn base() -> Value {
    json!({
        "schema_version": 3,
        "plugin_id": "com.example.widening",
        "name": "Widening",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "contributions": {
            "workspaces": [{
                "id": "board",
                "title": "Board",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "2.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor",
                "worker": "main",
                "drops": { "extensions": ["wav"], "max_files": 2, "max_bytes": 1024 },
                "connect": ["https://api.example.com/"]
            }]
        },
        "workers": [{
            "id": "main",
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "host_only_methods": ["control.status"]
        }],
        "triggers": [{
            "id": "tick",
            "kind": "interval",
            "worker": "main",
            "operation": "tick",
            "minimum_interval_seconds": 600,
            "catch_up": "skip"
        }],
        "event_channels": [{
            "id": "feed",
            "kind": "sse",
            "worker": "main",
            "operation": "feed",
            "url": "https://events.example.com/feed"
        }],
        "credentials": [{
            "id": "token",
            "label": "Token",
            "worker": "main",
            "allowed_origins": ["https://api.example.com"],
            "injection": { "location": "header", "name": "authorization" }
        }],
        "requested_permissions": [
            { "permission": "storage.kv", "worker": "main", "optional": true },
            {
                "permission": "net.fetch",
                "worker": "host",
                "scope": { "domains": ["api.example.com"] }
            }
        ],
        "required_services": [
            { "service_id": "com.example.ocr", "version": "1", "worker": "main" }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Example"
    })
}

pub(super) fn manifest(value: Value) -> PluginManifest {
    serde_json::from_value(value).expect("manifest fixture")
}

/// 在基准清单上做一次改动，返回改动后的清单相对基准是否扩权。
pub(super) fn widened(edit: impl FnOnce(&mut Value)) -> bool {
    let mut next = base();
    edit(&mut next);
    widens(&manifest(base()), &manifest(next))
}

fn push(value: &mut Value, item: Value) {
    value.as_array_mut().expect("array").push(item);
}

#[test]
fn identical_manifest_does_not_widen() {
    assert!(!widened(|_| {}));
    assert!(!widened(|value| value["version"] = json!("2.0.0")));
}

#[test]
fn removing_declarations_does_not_widen() {
    assert!(!widened(|value| {
        value["requested_permissions"]
            .as_array_mut()
            .unwrap()
            .remove(0);
        value["triggers"] = json!([]);
        value["event_channels"] = json!([]);
        value["credentials"] = json!([]);
        value["required_services"] = json!([]);
        let workspace = &mut value["contributions"]["workspaces"][0];
        workspace["connect"] = json!([]);
        workspace["drops"] = json!({ "extensions": [], "max_files": 1, "max_bytes": 512 });
    }));
    assert!(!widened(|value| {
        value["contributions"]["workspaces"] = json!([]);
        value["workers"][0]["host_only_methods"] = json!(["control.status", "control.stop"]);
    }));
}

#[test]
fn schema_change_widens() {
    let mut previous = base();
    previous["schema_version"] = json!(2);
    assert!(widens(&manifest(previous), &manifest(base())));
}

#[test]
fn new_permission_widens() {
    assert!(widened(|value| push(
        &mut value["requested_permissions"],
        json!({ "permission": "storage.blob", "worker": "main" })
    )));
}

#[test]
fn permission_moved_to_another_worker_widens() {
    assert!(widened(|value| {
        value["requested_permissions"][0]["worker"] = json!("host");
    }));
}

#[test]
fn optional_flip_widens_in_both_directions() {
    assert!(widened(|value| {
        value["requested_permissions"][0]["optional"] = json!(false);
    }));
    assert!(widened(|value| {
        value["requested_permissions"][1]["optional"] = json!(true);
    }));
}

#[test]
fn any_scope_change_widens() {
    assert!(widened(|value| {
        value["requested_permissions"][1]["scope"]["domains"] = json!(["*"]);
    }));
    assert!(widened(|value| {
        value["requested_permissions"][1]["scope"]["domains"] = json!([]);
    }));
}

#[test]
fn new_worker_widens() {
    assert!(widened(|value| {
        let mut extra = value["workers"][0].clone();
        extra["id"] = json!("extra");
        push(&mut value["workers"], extra);
    }));
}

#[test]
fn local_computer_mode_widens() {
    assert!(widened(|value| {
        value["workers"][0]["isolation"] = json!("dev_unrestricted");
    }));
}

#[test]
fn trusted_policy_widens() {
    assert!(widened(|value| {
        value["workers"][0]["execution_policy"] = json!("trusted");
    }));
}

#[test]
fn dropping_host_only_method_widens() {
    assert!(widened(|value| {
        value["workers"][0]["host_only_methods"] = json!([]);
    }));
}
