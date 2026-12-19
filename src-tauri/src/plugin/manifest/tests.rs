use super::*;

#[test]
fn path_traversal_is_rejected() {
    for value in ["../payload/a", "/payload/a", r"payload\..\a"] {
        assert!(!safe_relative(Path::new(value)));
    }
}

#[test]
fn v2_ui_only_legacy_agent_manifest_remains_compatible() {
    let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 2,
        "plugin_id": "example.workspace",
        "name": "Workspace",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace", "agent.request", "agent.events", "storage.kv"],
        "workspaces": [{
            "id": "main",
            "title": "Main",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor", "replace_both"],
            "default_placement": "replace_editor"
        }],
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/ui/index.html": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest.entrypoint.is_none());
    assert!(manifest.resource_limits.is_none());
}

#[test]
fn v1_serialization_does_not_gain_v2_fields() {
    let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 1,
        "plugin_id": "example.knowledge",
        "name": "Knowledge Provider",
        "version": "1.0.0",
        "entrypoint": "payload/provider.py",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["knowledge_provider", "fs.read_source"],
        "resource_limits": {"memory_mb": 256, "cpu_percent": 25},
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/provider.py": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .unwrap();
    let serialized = serde_json::to_value(manifest).unwrap();
    assert_eq!(serialized["schema_version"], 1);
    assert!(serialized.get("workspaces").is_none());
    assert!(serialized.get("agent_integration").is_none());
    assert!(serialized.get("contributions").is_none());
    assert!(serialized.get("workers").is_none());
    assert!(serialized.get("requested_permissions").is_none());
    assert!(serialized.get("required_services").is_none());
    assert!(serialized["entrypoint"].is_string());
    assert_eq!(serialized["protocol_version"], "1.0");
    assert!(serialized["resource_limits"].is_object());
}

#[test]
fn agent_context_requires_fixed_skill_entrypoint() {
    let base = serde_json::json!({
        "schema_version": 2,
        "plugin_id": "example.workspace",
        "name": "Workspace",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace", "agent.context"],
        "workspaces": [{
            "id": "main",
            "title": "Main",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "agent_integration": {"skill_entrypoint": "payload/agent/SKILL.md"},
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {
            "payload/ui/index.html": "a".repeat(64),
            "payload/agent/SKILL.md": "b".repeat(64)
        },
        "publisher": "Test",
        "signature": "x".repeat(40)
    });
    let manifest: PluginManifest = serde_json::from_value(base.clone()).unwrap();
    assert!(manifest.validate().is_ok());

    let mut invalid = base;
    invalid["agent_integration"]["skill_entrypoint"] =
        serde_json::Value::String("payload/agent/other.md".into());
    let manifest: PluginManifest = serde_json::from_value(invalid).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("agent_integration"))
    ));
}

pub(super) fn v3_manifest() -> serde_json::Value {
    serde_json::json!({
        "schema_version": 3,
        "plugin_id": "example.worker",
        "name": "Worker Example",
        "version": "2.0.0",
        "minimum_app_version": "0.4.0",
        "contributions": {
            "knowledge_providers": [{"id": "knowledge", "worker": "main"}],
            "workspaces": [{
                "id": "workspace",
                "title": "Workspace",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "worker": "main",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor"
            }],
            "skills": [{
                "id": "assistant",
                "entrypoint": "payload/agent/SKILL.md"
            }],
            "resources": [{
                "id": "icon",
                "path": "payload/resources/icon.png",
                "media_type": "image/png"
            }]
        },
        "workers": [{
            "id": "main",
            "entrypoint": "payload/worker/main.py",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": {
                "memory_mb": 512,
                "cpu_percent": 25,
                "max_inflight": 8
            }
        }],
        "requested_permissions": [
            {
                "permission": "fs.source.read",
                "worker": "main",
                "scope": {"paths": ["documents"]}
            },
            {"permission": "service.invoke", "worker": "main"},
            {"permission": "agent.context", "worker": "main", "optional": false}
        ],
        "required_services": [{
            "service_id": "stabledge.document-parser",
            "version": ">=1.2, <2.0",
            "worker": "main"
        }],
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {
            "payload/worker/main.py": "a".repeat(64),
            "payload/ui/index.html": "b".repeat(64),
            "payload/agent/SKILL.md": "c".repeat(64),
            "payload/resources/icon.png": "d".repeat(64)
        },
        "publisher": "Test",
        "publisher_key_id": "test-publisher-key",
        "signature": "x".repeat(40)
    })
}

#[test]
fn v3_manifest_parses_and_validates_worker_contracts() {
    let bytes = serde_json::to_vec(&v3_manifest()).unwrap();
    let manifest = PluginManifest::parse(&bytes).unwrap();
    assert_eq!(manifest.schema_version, 3);
    assert!(manifest.protocol_version.is_none());
    assert_eq!(manifest.workers.len(), 1);
    assert_eq!(manifest.required_services.len(), 1);
    assert_eq!(
        manifest.workers[0].activation,
        PluginWorkerActivation::OnDemand
    );
}

#[test]
fn v3_interval_trigger_references_declared_worker_and_has_minimum() {
    let mut value = v3_manifest();
    value["triggers"] = serde_json::json!([{
        "id": "sync-docs",
        "kind": "interval",
        "worker": "main",
        "operation": "docs.sync",
        "minimum_interval_seconds": 900,
        "default_enabled": true,
        "catch_up": "once"
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert_eq!(manifest.triggers[0].operation, "docs.sync");
}

#[test]
fn v3_rejects_trigger_below_minimum_or_unknown_worker() {
    let mut value = v3_manifest();
    value["triggers"] = serde_json::json!([{
        "id": "sync-docs",
        "kind": "interval",
        "worker": "missing",
        "operation": "docs.sync",
        "minimum_interval_seconds": 10,
        "catch_up": "skip"
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("triggers"))
    ));
}

#[test]
fn v3_event_channel_requires_declared_worker_permission_and_secure_transport() {
    let mut value = v3_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "events.connect",
            "worker": "main",
            "optional": true
        }));
    value["event_channels"] = serde_json::json!([{
        "id": "updates",
        "kind": "sse",
        "worker": "main",
        "operation": "events.consume",
        "url": "https://events.example.com/stream",
        "default_enabled": true
    }]);
    let manifest: PluginManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(manifest.validate().is_ok());
    let signed = manifest.signing_payload().unwrap();

    value["event_channels"][0]["url"] =
        serde_json::Value::String("http://events.example.com/stream".to_owned());
    let insecure: PluginManifest = serde_json::from_value(value).unwrap();
    assert_ne!(signed, insecure.signing_payload().unwrap());
    assert!(matches!(
        insecure.validate(),
        Err(ManifestError::InvalidField("event_channels"))
    ));
}

#[test]
fn v3_credential_ref_is_bound_to_worker_origin_and_injection() {
    let mut value = v3_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "net.fetch",
            "worker": "main",
            "scope": {
                "domains": ["open.example.com"],
                "methods": ["GET", "POST"]
            }
        }));
    value["credentials"] = serde_json::json!([{
        "id": "access-token",
        "label": "Access token",
        "worker": "main",
        "allowed_origins": ["https://open.example.com"],
        "injection": {
            "location": "header",
            "name": "authorization",
            "prefix": "Bearer "
        }
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert_eq!(manifest.credentials[0].id, "access-token");
    assert_eq!(manifest.credentials[0].kind, PluginCredentialKind::Static);
}

#[test]
fn v3_oauth_credential_declares_host_owned_pkce_flow_without_secrets() {
    let mut value = v3_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "net.fetch",
            "worker": "main",
            "scope": {"domains": ["open.example.com"], "methods": ["GET"]}
        }));
    value["credentials"] = serde_json::json!([{
        "id": "account",
        "label": "Example account",
        "kind": "oauth2",
        "worker": "main",
        "allowed_origins": ["https://open.example.com"],
        "injection": {
            "location": "header",
            "name": "authorization",
            "prefix": "Bearer "
        },
        "oauth2": {
            "authorization_endpoint": "https://auth.example.com/oauth/authorize",
            "token_endpoint": "https://auth.example.com/oauth/token",
            "client_id": "desktop-client",
            "scopes": ["docs.read"],
            "callback_mode": "loopback",
            "client_auth": "none",
            "token_request_encoding": "form",
            "response": {
                "access_token": "/data/access_token",
                "refresh_token": "/data/refresh_token",
                "expires_in": "/data/expires_in"
            },
            "authorization_params": {"access_type": "offline"}
        }
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert_eq!(manifest.credentials[0].kind, PluginCredentialKind::Oauth2);
}

#[test]
fn v3_rejects_oauth_secret_or_reserved_protocol_params_in_manifest() {
    let mut value = v3_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "net.fetch",
            "worker": "main"
        }));
    value["credentials"] = serde_json::json!([{
        "id": "account",
        "label": "Example account",
        "kind": "oauth2",
        "worker": "main",
        "allowed_origins": ["https://open.example.com"],
        "injection": {"location": "header", "name": "authorization"},
        "oauth2": {
            "authorization_endpoint": "https://auth.example.com/oauth/authorize",
            "token_endpoint": "https://auth.example.com/oauth/token",
            "client_id": "desktop-client",
            "callback_mode": "custom_scheme",
            "token_params": {"client_secret": "must-not-be-packaged"}
        }
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("credentials"))
    ));
}

#[test]
fn v3_rejects_credential_ref_without_net_permission_or_https_origin() {
    let mut value = v3_manifest();
    value["credentials"] = serde_json::json!([{
        "id": "access-token",
        "label": "Access token",
        "worker": "main",
        "allowed_origins": ["http://example.com"],
        "injection": {
            "location": "query",
            "name": "token"
        }
    }]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("credentials"))
    ));
}

#[test]
fn v3_workspace_skill_and_required_agent_context_are_atomic() {
    let valid: PluginManifest = serde_json::from_value(v3_manifest()).unwrap();
    assert!(valid.validate().is_ok());

    let mut skill_without_context = v3_manifest();
    skill_without_context["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .retain(|item| item["permission"] != "agent.context");
    let manifest: PluginManifest = serde_json::from_value(skill_without_context).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("contributions"))
    ));

    let mut context_without_skill = v3_manifest();
    context_without_skill["contributions"]["skills"] = serde_json::json!([]);
    let manifest: PluginManifest = serde_json::from_value(context_without_skill).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("contributions"))
    ));
}

#[test]
fn v3_skill_only_plugin_is_valid_without_workspace_worker_or_permissions() {
    let mut value = v3_manifest();
    value["plugin_id"] = "example.skill-only".into();
    value["plugin_type"] = "skill".into();
    value["contributions"] = serde_json::json!({
        "skills": [{
            "id": "assistant",
            "entrypoint": "payload/agent/SKILL.md"
        }]
    });
    value["workers"] = serde_json::json!([]);
    value["requested_permissions"] = serde_json::json!([]);
    value["required_services"] = serde_json::json!([]);
    value["files"] = serde_json::json!({
        "payload/agent/SKILL.md": "c".repeat(64)
    });

    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest.signature.is_some());
}

#[test]
fn v3_topbar_items_are_declarative_and_reference_signed_contributions() {
    let mut value = v3_manifest();
    value["contributions"]["topbar_items"] = serde_json::json!([{
        "id": "performance",
        "side": "right",
        "label": "Performance",
        "tooltip": "Computer performance",
        "priority": 20,
        "workspace": "workspace",
        "worker": "main",
        "method": "topbar.performance",
        "refresh_seconds": 10
    }]);
    let manifest: PluginManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(manifest.validate().is_ok());
    assert_eq!(
        manifest.contributions.unwrap().topbar_items[0].label,
        "Performance"
    );

    value["contributions"]["topbar_items"][0]["method"] = "worker.health".into();
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("contributions"))
    ));
}

#[test]
fn v3_static_topbar_needs_no_workspace_worker_or_payload() {
    let mut value = v3_manifest();
    value["plugin_id"] = "com.stabledge.perf-monitor".into();
    value["contributions"] = serde_json::json!({
        "topbar_items": [{
            "id": "build-status",
            "side": "left",
            "label": "Ready",
            "priority": 50
        }]
    });
    value["workers"] = serde_json::json!([]);
    value["requested_permissions"] = serde_json::json!([]);
    value["required_services"] = serde_json::json!([]);
    value["files"] = serde_json::json!({});

    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}

#[test]
fn perf_monitor_uses_the_generic_sandbox_surface_contract() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../plugin/com.stabledge.perf-monitor/plugin.json");
    let manifest = super::tests_platforms::parse_repo_manifest(&std::fs::read(path).unwrap());
    let contributions = manifest.contributions.unwrap();
    assert!(manifest.workers.is_empty());
    assert!(!manifest.files.is_empty());
    assert!(contributions.workspaces.is_empty());
    assert!(contributions.skills.is_empty());
    assert_eq!(
        contributions.topbar_items[0].entrypoint.as_deref(),
        Some("payload/ui/topbar.html")
    );
}

#[test]
fn v3_allows_javascript_inside_worker_directory() {
    let mut value = v3_manifest();
    value["workers"][0]["entrypoint"] = "payload/worker/main.mjs".into();
    let files = value["files"].as_object_mut().unwrap();
    files.remove("payload/worker/main.py");
    files.insert(
        "payload/worker/main.mjs".into(),
        serde_json::Value::String("a".repeat(64)),
    );
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}

#[test]
fn v3_rejects_unknown_worker_references_and_unlisted_entrypoints() {
    let mut unknown_worker = v3_manifest();
    unknown_worker["requested_permissions"][0]["worker"] = "missing".into();
    let manifest: PluginManifest = serde_json::from_value(unknown_worker).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("requested_permissions"))
    ));

    let mut unlisted_entrypoint = v3_manifest();
    unlisted_entrypoint["files"]
        .as_object_mut()
        .unwrap()
        .remove("payload/worker/main.py");
    let manifest: PluginManifest = serde_json::from_value(unlisted_entrypoint).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("workers"))
    ));
}

#[test]
fn v3_service_requires_valid_range_and_invoke_permission() {
    let mut invalid_range = v3_manifest();
    invalid_range["required_services"][0]["version"] = "not a range".into();
    let manifest: PluginManifest = serde_json::from_value(invalid_range).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("required_services"))
    ));

    let mut missing_permission = v3_manifest();
    missing_permission["requested_permissions"] = serde_json::json!([
        {
            "permission": "fs.source.read",
            "worker": "main",
            "scope": {"paths": ["documents"]}
        },
        {"permission": "agent.context", "worker": "main", "optional": false}
    ]);
    let manifest: PluginManifest = serde_json::from_value(missing_permission).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("required_services"))
    ));
}

mod isolation;
