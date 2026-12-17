//! `server/mod.rs` 的单测：维护期拦截、路径取值与路由表结构不变量。

use super::gateway_state::{gateway_conversations_dir, gateway_user_root};
use super::{file_write_body_limit, maintenance_blocks_path, subagent_idle_body_limit};
use crate::state::{AccountScope, AccountScopeSnapshot};
use axum::{routing::post, Json, Router};
use base64::Engine as _;

#[test]
fn maintenance_blocks_gateway_business_routes_but_keeps_health() {
    assert!(maintenance_blocks_path(true, "/secure/memory/append"));
    assert!(maintenance_blocks_path(true, "/secure/agent-output/record"));
    assert!(!maintenance_blocks_path(true, "/health"));
    assert!(!maintenance_blocks_path(false, "/secure/memory/append"));
}

#[test]
fn gateway_path_getters_follow_shared_scope_updates() {
    let scope = AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant-a".into(),
        user_id: "user-a".into(),
        user_hash: "hash-a".into(),
        user_root: "root-a".into(),
        ..Default::default()
    });

    assert_eq!(
        gateway_user_root(&scope),
        std::path::PathBuf::from("root-a")
    );
    assert_eq!(
        gateway_conversations_dir(&scope),
        std::path::PathBuf::from("root-a").join(crate::state::paths::CONVERSATIONS)
    );

    scope.replace(AccountScopeSnapshot {
        tenant_id: "tenant-b".into(),
        user_id: "user-b".into(),
        user_hash: "hash-b".into(),
        user_root: "root-b".into(),
        ..Default::default()
    });

    assert_eq!(
        gateway_user_root(&scope),
        std::path::PathBuf::from("root-b")
    );
    assert_eq!(
        gateway_conversations_dir(&scope),
        std::path::PathBuf::from("root-b").join(crate::state::paths::CONVERSATIONS)
    );
}

/// 结构不变量：主 Router 里每一条 `.route(` 都必须出现在 token 中间件之前
/// （axum `layer` 只包裹它之前注册的路由），且 `/serve-local-file` 不得复活；
/// 插件 UI Router 只能有 `PLUGIN_UI_ASSET_ROUTE` 一条路由。
#[test]
fn every_gateway_route_sits_behind_the_token_layer() {
    let source = include_str!("mod.rs");
    let start = source
        .find("fn build_router(")
        .expect("build_router present");
    // build_router 是 mod.rs 里最后一个函数，其后紧跟测试模块声明。
    let end = source[start..]
        .find("#[cfg(test)]")
        .expect("test module declarations after build_router")
        + start;
    let gateway = &source[start..end];
    let layer_at = gateway
        .find("auth::require_security_token")
        .expect("gateway router must install auth::require_security_token");
    let last_route_at = gateway.rfind(".route(").expect("routes present");
    assert!(
        last_route_at < layer_at,
        "a `.route(` was added after the token layer; move it above the layer"
    );
    assert!(!gateway.contains("serve-local-file"));

    let plugin_ui_source = include_str!("plugin_ui.rs");
    let plugin_start = plugin_ui_source
        .find("fn build_plugin_ui_router(")
        .expect("build_plugin_ui_router present in plugin_ui.rs");
    let plugin_ui = &plugin_ui_source[plugin_start..];
    let plugin_ui = &plugin_ui[..plugin_ui.find("#[cfg(test)]").unwrap_or(plugin_ui.len())];
    assert_eq!(
        plugin_ui.matches(".route(").count(),
        1,
        "plugin UI port must expose exactly one route"
    );
    assert!(plugin_ui.contains("PLUGIN_UI_ASSET_ROUTE"));
}

#[tokio::test]
async fn file_write_route_accepts_multi_megabyte_base64_json_body() {
    let app = Router::new().route(
        "/secure/file/write",
        post(|Json(_payload): Json<serde_json::Value>| async {
            Json(serde_json::json!({ "success": true }))
        })
        .layer(file_write_body_limit()),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await });

    let raw = vec![0x5a; 2_200_000];
    let response = reqwest::Client::new()
        .post(format!("http://{address}/secure/file/write"))
        .json(&serde_json::json!({
            "path": "out/theme-style-grid.png",
            "content_base64": base64::engine::general_purpose::STANDARD.encode(raw),
            "thread_id": "thread-test"
        }))
        .send()
        .await
        .unwrap();

    assert!(response.status().is_success());
    server.abort();
}

#[tokio::test]
async fn subagent_idle_route_accepts_payload_over_default_two_megabytes() {
    let app = Router::new().route(
        "/secure/subagent-idle",
        post(|Json(_payload): Json<serde_json::Value>| async {
            Json(serde_json::json!({ "ok": true }))
        })
        .layer(subagent_idle_body_limit()),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await });

    let response = reqwest::Client::new()
        .post(format!("http://{address}/secure/subagent-idle"))
        .json(&serde_json::json!({
            "action": "save",
            "parent_thread_id": "parent",
            "instance_thread_id": "subagent-inst",
            "payload": { "codec": "zlib+base64", "data": "A".repeat(6 * 1024 * 1024) }
        }))
        .send()
        .await
        .unwrap();

    assert!(response.status().is_success());
    server.abort();
}
