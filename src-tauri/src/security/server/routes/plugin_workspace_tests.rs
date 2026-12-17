use super::*;

#[test]
fn blob_content_type_rejects_anything_executable() {
    for media_type in [
        "image/svg+xml",
        "text/html",
        "text/html; charset=utf-8",
        "application/javascript",
        "image/png; charset=utf-8",
        "",
    ] {
        assert!(
            static_blob_content_type(media_type).is_none(),
            "{media_type} 不该被回吐"
        );
    }
}

#[test]
fn blob_content_type_echoes_known_image_types() {
    for media_type in [
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "image/avif",
        "image/bmp",
    ] {
        assert_eq!(static_blob_content_type(media_type), Some(media_type));
    }
}

#[test]
fn agent_file_attachment_requires_complete_workspace_binding() {
    let request = serde_json::json!({
        "action": "attach_files",
        "instance_id": "instance-1",
        "plugin_id": "plugin-1",
        "workspace_id": "main",
        "snapshot_version": 7,
        "skill_name": "plugin.plugin-1",
        "paths": ["D:\\audio\\meeting.wav"],
        "thread_id": "thread-1"
    });
    assert!(matches!(
        serde_json::from_value::<PluginWorkspaceActionRequest>(request),
        Ok(PluginWorkspaceActionRequest::AttachFiles { .. })
    ));

    let missing_binding = serde_json::json!({
        "action": "attach_files",
        "instance_id": "instance-1",
        "paths": ["D:\\audio\\meeting.wav"]
    });
    assert!(
        serde_json::from_value::<PluginWorkspaceActionRequest>(missing_binding).is_err(),
        "Agent 文件摆渡不能只凭 instance_id 构造身份"
    );
}

#[test]
fn agent_open_carries_the_anchor_thread_and_stays_compatible_without_it() {
    let anchored = serde_json::json!({
        "action": "open",
        "plugin_id": "plugin-1",
        "workspace_id": "main",
        "placement": "replace_editor",
        "thread_id": "thread-1"
    });
    assert!(matches!(
        serde_json::from_value::<PluginWorkspaceActionRequest>(anchored),
        Ok(PluginWorkspaceActionRequest::Open { thread_id: Some(ref id), .. }) if id == "thread-1"
    ));

    let legacy = serde_json::json!({
        "action": "open",
        "plugin_id": "plugin-1",
        "workspace_id": "main",
        "placement": "replace_editor"
    });
    assert!(matches!(
        serde_json::from_value::<PluginWorkspaceActionRequest>(legacy),
        Ok(PluginWorkspaceActionRequest::Open {
            thread_id: None,
            ..
        })
    ));
}

#[test]
fn capture_view_requires_binding_thread_and_declared_provider_identity() {
    let request = serde_json::json!({
        "action": "capture_view",
        "instance_id": "instance-1",
        "plugin_id": "plugin-1",
        "workspace_id": "main",
        "snapshot_version": 7,
        "skill_name": "plugin.plugin-1",
        "thread_id": "thread-1",
        "provider_id": "canvas"
    });
    assert!(matches!(
        serde_json::from_value::<PluginWorkspaceActionRequest>(request),
        Ok(PluginWorkspaceActionRequest::CaptureView { .. })
    ));
}

/// blob 走的是 iframe 同源地址：图片靠 `img-src 'self'`，任意类型经 `fetch()`
/// 靠 `connect-src 'self'`。CSP 若哪天收紧到不含 `'self'`，插件里的图片会集体
/// 变裂图、`fetch(blob.src)` 会被拦，这里锁住这个前提；同时锁住不放行 `http:`
/// 与外部 origin——`connect-src` 只能是 `'self'`，因为 plugin UI 端口上只有
/// 资产路由（`GatewayPorts`），任何外部 origin 都等于给插件开裸网络面。
#[test]
fn csp_allows_same_origin_assets_and_fetch_but_blocks_external_connect() {
    assert!(PLUGIN_CSP.contains("img-src 'self'"));
    assert!(!PLUGIN_CSP.contains("http:"));
    let connect = PLUGIN_CSP
        .split(';')
        .map(str::trim)
        .find(|directive| directive.starts_with("connect-src"))
        .expect("connect-src must be explicit");
    assert_eq!(connect, "connect-src 'self'");
}

use super::asset::{theme_stylesheet_response, BRIDGE_SCRIPT_ASSET, THEME_STYLESHEET_ASSET};

const THEME_TEST_HTML: &str = "<html><head><title>t</title></head><body></body></html>";

fn injected(host_theme: bool) -> String {
    String::from_utf8(
        inject_bridge(THEME_TEST_HTML.as_bytes().to_vec(), "tok", host_theme).unwrap(),
    )
    .unwrap()
}

#[test]
fn host_theme_injects_stylesheet_link_before_bridge_script_in_head() {
    let html = injected(true);
    let link = format!(
        r#"<link rel="stylesheet" href="{}/tok/{THEME_STYLESHEET_ASSET}">"#,
        crate::security::server::PLUGIN_UI_ASSET_PREFIX
    );
    let script = format!(
        r#"<script src="{}/tok/{BRIDGE_SCRIPT_ASSET}"></script>"#,
        crate::security::server::PLUGIN_UI_ASSET_PREFIX
    );
    let link_at = html.find(&link).expect("theme link injected");
    let script_at = html.find(&script).expect("bridge script injected");
    let head_close = html.find("</head>").unwrap();
    assert!(link_at < script_at && script_at < head_close);
}

#[test]
fn theme_none_injects_bridge_without_stylesheet_link() {
    let html = injected(false);
    assert!(html.contains(BRIDGE_SCRIPT_ASSET));
    assert!(!html.contains(THEME_STYLESHEET_ASSET));
    assert!(!html.contains("<link"));
}

#[test]
fn injection_without_head_still_prepends_link_and_script() {
    let html =
        String::from_utf8(inject_bridge(b"<main>x</main>".to_vec(), "tok", true).unwrap()).unwrap();
    assert!(html.starts_with("<link rel=\"stylesheet\""));
    assert!(html.ends_with("<main>x</main>"));
}

#[test]
fn theme_stylesheet_route_serves_css_without_html_csp() {
    let response =
        theme_stylesheet_response(crate::plugin::generated_theme::STYLESHEET_CSS.as_bytes());
    let headers = response.headers();
    assert_eq!(
        headers.get(axum::http::header::CONTENT_TYPE).unwrap(),
        "text/css; charset=utf-8"
    );
    assert_eq!(
        headers
            .get(axum::http::header::X_CONTENT_TYPE_OPTIONS)
            .unwrap(),
        "nosniff"
    );
    assert!(headers
        .get(axum::http::header::CONTENT_SECURITY_POLICY)
        .is_none());
}

/// 样式表走同源 `<link>`：CSP 必须保留 `style-src 'self'`。
#[test]
fn csp_allows_same_origin_stylesheet() {
    let style = PLUGIN_CSP
        .split(';')
        .map(str::trim)
        .find(|directive| directive.starts_with("style-src"))
        .expect("style-src must be explicit");
    assert!(style.contains("'self'"));
}

#[test]
fn embedded_theme_stylesheet_defines_every_variable_for_both_modes() {
    let css = crate::plugin::generated_theme::STYLESHEET_CSS;
    assert!(css.contains(":root {"));
    assert!(css.contains(r#":root[data-theme="dark"] {"#));
    for name in crate::plugin::generated_theme::VARIABLES {
        assert_eq!(
            css.matches(&format!("{name}:")).count(),
            2,
            "{name} 亮暗各定义一次"
        );
    }
    for class in [
        ".se-btn",
        ".se-btn--primary",
        ".se-btn--secondary",
        ".se-btn--ghost",
        ".se-input",
        ".se-select",
        ".se-textarea",
        ".se-checkbox",
        ".se-switch",
        ".se-card",
        ".se-badge",
        ".se-list",
        ".se-list__item",
    ] {
        assert!(css.contains(class), "缺少组件类 {class}");
    }
}

#[test]
fn quota_error_body_distinguishes_kv_item_limit_and_preserves_sizes() {
    let error = WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::KvItemTooLarge {
            key: "poster-assets".to_string(),
            actual_bytes: 70_000,
            limit_bytes: 65_536,
        },
    );
    assert_eq!(error.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(error.body["code"], "PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE");
    assert_eq!(error.body["details"]["key"], "poster-assets");
    assert_eq!(error.body["details"]["actualBytes"], 70_000);
    assert_eq!(error.body["details"]["limitBytes"], 65_536);
}

#[test]
fn rate_limit_errors_keep_dedicated_code_and_are_retryable() {
    let publish = WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::RateLimited,
    );
    assert_eq!(publish.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(publish.body["code"], "PLUGIN_WORKSPACE_RATE_LIMITED");
    assert_eq!(publish.body["retryable"], true);
    assert_eq!(publish.body["details"]["scope"], "publish");

    let read = WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::ReadRateLimited,
    );
    assert_eq!(read.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(read.body["code"], "PLUGIN_WORKSPACE_RATE_LIMITED");
    assert_eq!(read.body["retryable"], true);
    assert_eq!(read.body["details"]["scope"], "read");
    // 读限流文案不得再写成“发布过于频繁”。
    assert!(read.body["message"].as_str().unwrap().contains("读取"));
    assert!(!read.body["message"].as_str().unwrap().contains("发布"));
}

#[test]
fn snapshot_not_updated_has_dedicated_code_and_is_not_blindly_retryable() {
    let error = WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::SnapshotNotUpdated,
    );
    assert_eq!(error.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error.body["code"], "PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED");
    assert_eq!(error.body["retryable"], false);
    assert_eq!(
        error.body["details"]["applyWindowMs"],
        ACTION_APPLY_WINDOW.as_millis() as u64
    );
}

#[test]
fn expired_session_has_dedicated_recoverable_error() {
    let error = WorkspaceActionError::from_workspace(
        crate::plugin::workspace::PluginWorkspaceError::SessionExpired,
    );
    assert_eq!(error.status, StatusCode::UNAUTHORIZED);
    assert_eq!(error.body["code"], "PLUGIN_WORKSPACE_SESSION_EXPIRED");
    assert_eq!(error.body["retryable"], true);
    assert_eq!(error.body["details"]["recovery"], "reopen_workspace");
}

#[test]
fn action_apply_window_covers_common_plugin_debounce() {
    // 插件常见 debounce 1–3s + 渲染 + publish 往返；窗口必须显著大于 2s 旧值，
    // 同时小于 Sidecar invoke_action 的 HTTP 超时（20s，见 security_proxy/plugin.py）。
    assert!(ACTION_APPLY_WINDOW >= std::time::Duration::from_secs(5));
    assert!(ACTION_APPLY_WINDOW < std::time::Duration::from_secs(20));
}

#[test]
fn generic_status_errors_still_map_to_request_failed() {
    let error: WorkspaceActionError = StatusCode::BAD_GATEWAY.into();
    assert_eq!(error.body["code"], "PLUGIN_WORKSPACE_REQUEST_FAILED");
    assert_eq!(error.body["retryable"], false);
}
