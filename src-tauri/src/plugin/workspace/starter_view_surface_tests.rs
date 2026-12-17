//! 示例卡「查看」浮层：签发（四种错误、成功时的会话种类与上下文）和 `starter_view` 会话的白名单。

use super::*;
use crate::plugin::generated_workspace_protocol::methods;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::starter::provider::{cache_key, parse_starter_list, StarterCache};
use crate::plugin::starter::resolve::tests::manifest_json;
use crate::plugin::starter::view::PluginStarterCardSource;
use crate::plugin::workspace::agent_surface_fixture::{fixture, AGENT_LITE, STORAGE_KV};
use crate::plugin::workspace::package_check::seed_installed_entry;
use crate::plugin::workspace::surface_capability::{
    surface_allows_method, surface_denies, WORKSPACE_SURFACE_KIND,
};
use crate::plugin::workspace::PluginWorkspaceError;
use serde_json::json;

const PLUGIN_ID: &str = "com.example.notes";
const ENTRY: &str = "payload/ui/index.html";
const WORKSPACE: &str = "main";
const VIEW_CARD: &str = "today";
/// 在列表里、但没声明 view 的卡。
const PLAIN_CARD: &str = "open";
const REF: &str = "doc-42";
const LOCALE: &str = "zh-CN";
const TRANSLATED_TITLE: &str = "主界面";
const PORT: u16 = 4321;

fn manifest() -> PluginManifest {
    let mut value = manifest_json();
    value["contributions"]["starter_cards"][0]["view"] =
        json!({"workspace": WORKSPACE, "ref": REF});
    value["i18n"]["languages"][1]["workspaces"] = json!({WORKSPACE: {"title": TRANSLATED_TITLE}});
    serde_json::from_value(value).expect("manifest")
}

/// 装好插件；`seed` 为假时不放入口文件，模拟包文件被删。
fn install(status: &str, seed: bool) -> (tempfile::TempDir, PluginWorkspaceService) {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    let mut manifest = manifest();
    if seed {
        let plugin_root = root.path().join(crate::state::paths::PLUGIN);
        seed_installed_entry(&plugin_root, &mut manifest, ENTRY);
    }
    service
        .registry
        .upsert(&manifest, "test", status, "", &[])
        .expect("registry");
    (root, service)
}

fn request(card_id: &str, source: PluginStarterCardSource) -> PluginStarterViewOpenRequest {
    PluginStarterViewOpenRequest {
        plugin_id: PLUGIN_ID.to_owned(),
        card_id: card_id.to_owned(),
        source,
    }
}

fn open(
    service: &PluginWorkspaceService,
    request: &PluginStarterViewOpenRequest,
    user_scope: &str,
) -> Result<PluginStarterViewSession, StarterViewOpenError> {
    service.open_starter_view_surface(request, user_scope, LOCALE, PORT)
}

#[test]
fn opens_session_with_starter_view_kind_and_card_context() {
    let (_root, service) = install("enabled", true);
    let session = open(
        &service,
        &request(VIEW_CARD, PluginStarterCardSource::Static),
        "u1",
    )
    .expect("session");
    assert_eq!(session.workspace_id, WORKSPACE);
    assert_eq!(session.title, TRANSLATED_TITLE);
    assert!(session.url.contains(&PORT.to_string()));
    let context = serde_json::to_value(&session.initial_context).unwrap();
    assert_eq!(
        context,
        json!({"card_id": VIEW_CARD, "source": "static", "ref": REF, "locale": LOCALE})
    );
    let sessions = service.sessions.read().unwrap();
    let record = sessions
        .values()
        .find(|record| record.instance_id == session.instance_id)
        .expect("record");
    assert_eq!(record.surface_kind, STARTER_VIEW_SURFACE_KIND);
    assert_eq!(record.workspace_id, WORKSPACE);
    assert_eq!(record.default_worker_id, None);
}

#[test]
fn dynamic_card_uses_latest_cache_ref_regardless_of_locale() {
    let (_root, service) = install("enabled", true);
    let manifest = manifest();
    let user_scope = "starter-view-dynamic";
    let key = cache_key(user_scope, PLUGIN_ID);
    let body = json!({"cards": [{"id": "fresh", "label": "Fresh",
        "view": {"workspace": WORKSPACE, "ref": "fresh-ref"}}]});
    let cards = parse_starter_list(&body.to_string(), &manifest);
    let cache = StarterCache::global();
    let interval = std::time::Duration::from_secs(1);
    assert!(cache.begin_refresh(&key, "1.0.0", "en-US", interval, std::time::Instant::now()));
    cache.finish_refresh(&key, "1.0.0", "en-US", cards);
    let session = open(
        &service,
        &request("fresh", PluginStarterCardSource::Dynamic),
        user_scope,
    )
    .expect("session");
    assert_eq!(
        session.initial_context.reference.as_deref(),
        Some("fresh-ref")
    );
    assert_eq!(
        session.initial_context.source,
        PluginStarterCardSource::Dynamic
    );
}

#[test]
fn reports_card_not_found_not_declared_and_open_failed() {
    let (_root, service) = install("enabled", true);
    let missing = request("missing", PluginStarterCardSource::Static);
    assert_eq!(
        open(&service, &missing, "u2").unwrap_err(),
        StarterViewOpenError::CardNotFound
    );
    let wrong_source = request(VIEW_CARD, PluginStarterCardSource::Dynamic);
    assert_eq!(
        open(&service, &wrong_source, "u2").unwrap_err(),
        StarterViewOpenError::CardNotFound
    );
    let plain = request(PLAIN_CARD, PluginStarterCardSource::Static);
    assert_eq!(
        open(&service, &plain, "u2").unwrap_err(),
        StarterViewOpenError::NotDeclared
    );

    let (_unseeded_root, unseeded) = install("enabled", false);
    let view = request(VIEW_CARD, PluginStarterCardSource::Static);
    let error = open(&unseeded, &view, "u2").unwrap_err();
    assert_eq!(error, StarterViewOpenError::OpenFailed);
    assert_eq!(error.code(), "PLUGIN_STARTER_VIEW_OPEN_FAILED");
}

#[test]
fn disabled_or_missing_plugin_reports_plugin_disabled() {
    let view = request(VIEW_CARD, PluginStarterCardSource::Static);
    let (_root, disabled) = install("disabled", true);
    assert_eq!(
        open(&disabled, &view, "u3").unwrap_err(),
        StarterViewOpenError::PluginDisabled
    );
    let mut other = view.clone();
    other.plugin_id = "com.example.absent".to_owned();
    assert_eq!(
        open(&disabled, &other, "u3").unwrap_err(),
        StarterViewOpenError::PluginDisabled
    );
}

#[test]
fn starter_view_session_only_passes_whitelisted_methods() {
    let fixture = fixture(&[STORAGE_KV]);
    let view = fixture.open(STARTER_VIEW_SURFACE_KIND);
    let service = &fixture.service;
    assert!(service
        .authorized_method_session(&view, methods::STORAGE_GET, STORAGE_KV)
        .is_ok());
    for method in [methods::STORAGE_SET, methods::STORAGE_DELETE] {
        let denied = service.authorized_method_session(&view, method, STORAGE_KV);
        assert!(
            matches!(denied, Err(PluginWorkspaceError::PermissionDenied)),
            "{method}"
        );
    }
    assert!(matches!(
        service.session_plugin_id(&view),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    assert!(surface_denies(STARTER_VIEW_SURFACE_KIND, AGENT_LITE));
    assert!(surface_denies(STARTER_VIEW_SURFACE_KIND, "storage.blob"));
    for method in [
        methods::STORAGE_USAGE,
        methods::WINDOW_OPEN,
        methods::CHAT_INSERT_CHIP,
    ] {
        assert!(
            !surface_allows_method(STARTER_VIEW_SURFACE_KIND, method),
            "{method}"
        );
    }
    for method in [
        methods::WORKER_INVOKE,
        methods::UI_CLOSE,
        methods::STARTER_VIEW_APPLY,
    ] {
        assert!(
            surface_allows_method(STARTER_VIEW_SURFACE_KIND, method),
            "{method}"
        );
    }
}

#[test]
fn apply_is_rejected_from_every_other_surface() {
    let fixture = fixture(&[STORAGE_KV]);
    let workspace = fixture.open(WORKSPACE_SURFACE_KIND);
    let service = &fixture.service;
    assert!(service
        .authorized_method_session(&workspace, methods::STORAGE_SET, STORAGE_KV)
        .is_ok());
    assert!(service.session_plugin_id(&workspace).is_ok());
    assert!(matches!(
        service.authorized_method_session(&workspace, methods::STARTER_VIEW_APPLY, STORAGE_KV),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    for surface in ["workspace", "window", "editor", "topbar", "studio_preview"] {
        assert!(
            !surface_allows_method(surface, methods::STARTER_VIEW_APPLY),
            "{surface}"
        );
        assert!(
            surface_allows_method(surface, methods::STORAGE_SET),
            "{surface}"
        );
    }
}
