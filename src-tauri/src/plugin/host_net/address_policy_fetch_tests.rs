//! 地址策略在 `fetch` 入口上的端到端用例：建连前拒绝、凭据不外泄、重定向不跟随、Host 面授权。
//! 纯地址分类与解析用例见 `address_policy_tests.rs`。

use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::address_policy_tests::{allow_local, public_only};
use super::{fetch, fetch_with_credentials};
use crate::plugin::codes::{PLUGIN_HOST_NET_DENIED, PLUGIN_HOST_NET_PRIVATE_TARGET};

#[tokio::test]
async fn fetch_rejects_loopback_without_net_local_before_connecting() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let params = json!({ "url": format!("http://{address}/admin") }).to_string();
    let error = fetch(&params, public_only()).await.unwrap_err();
    assert_eq!(error.code, PLUGIN_HOST_NET_PRIVATE_TARGET);
    let accepted = tokio::time::timeout(Duration::from_millis(200), listener.accept()).await;
    assert!(
        accepted.is_err(),
        "no connection may reach the local service"
    );

    let file = json!({ "url": "file:///etc/passwd" }).to_string();
    assert_eq!(
        fetch(&file, allow_local()).await.unwrap_err().code,
        PLUGIN_HOST_NET_DENIED
    );
}

#[tokio::test]
async fn credentials_are_not_leaked_by_private_target_errors() {
    let params = json!({ "url": "http://10.0.0.1/x" }).to_string();
    let error = fetch_with_credentials(
        &params,
        vec![super::HostNetCredentialInjection {
            location: crate::plugin::manifest::PluginCredentialLocation::Query,
            name: "token".to_owned(),
            prefix: String::new(),
            secret: "must-never-appear".to_owned(),
        }],
        public_only(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, PLUGIN_HOST_NET_PRIVATE_TARGET);
    assert!(!error.message.contains("must-never-appear"));
}

/// 重定向不自动跟随：3xx 原样交回插件，Location 指向的地址不会被访问。
#[tokio::test]
async fn redirects_are_returned_to_the_plugin_not_followed() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 1024];
        let _ = socket.read(&mut buf).await;
        socket
            .write_all(
                b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest\r\nContent-Length: 0\r\n\r\n",
            )
            .await
            .unwrap();
    });
    let params = json!({ "url": format!("http://{address}/go") }).to_string();
    let response = fetch(&params, allow_local()).await.unwrap();
    assert_eq!(response.status(), 302);
}

fn net_local_manifest(declare_local: bool) -> crate::plugin::manifest::PluginManifest {
    let mut permissions =
        vec![json!({ "permission": "net.fetch", "worker": "host", "optional": false })];
    if declare_local {
        permissions.push(json!({ "permission": "net.local", "worker": "host", "optional": true }));
    }
    serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": "example.net-local",
        "name": "Net Local",
        "version": "1.0.0",
        "minimum_app_version": "0.4.5",
        "contributions": {
            "topbar_items": [{ "id": "probe", "side": "right", "label": "Probe" }]
        },
        "requested_permissions": permissions,
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

/// 插件 UI（Host 面）入口：未声明 / 未勾选 net.local 时拒绝本地地址，勾选后放行，撤销后再次拒绝。
#[tokio::test]
async fn host_surface_policy_follows_the_optional_net_local_grant() {
    let root = tempfile::tempdir().unwrap();
    let registry = crate::plugin::registry::PluginRegistry::new(root.path().to_path_buf());
    let manifest = net_local_manifest(true);
    registry
        .upsert(
            &manifest,
            "developer",
            "enabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();
    registry.replace_host_permissions(&manifest, None).unwrap();

    let loopback = json!({ "url": "http://127.0.0.1:1/health", "timeout_ms": 200 }).to_string();
    let policy = super::host_surface_policy(&registry, &manifest).unwrap();
    assert!(!policy.allows_local());
    assert_eq!(
        fetch(&loopback, policy).await.unwrap_err().code,
        PLUGIN_HOST_NET_PRIVATE_TARGET
    );

    assert!(registry
        .set_optional_host_permission(&manifest.plugin_id, "net.local", true)
        .unwrap());
    let policy = super::host_surface_policy(&registry, &manifest).unwrap();
    assert!(policy.allows_local());
    // 放行后进入真实连接阶段：端口 1 无服务，得到的是网络失败而非地址拒绝。
    assert_ne!(
        fetch(&loopback, policy).await.unwrap_err().code,
        PLUGIN_HOST_NET_PRIVATE_TARGET
    );

    assert!(registry
        .set_optional_host_permission(&manifest.plugin_id, "net.local", false)
        .unwrap());
    assert!(!super::host_surface_policy(&registry, &manifest)
        .unwrap()
        .allows_local());

    let undeclared = net_local_manifest(false);
    assert!(!super::host_surface_policy(&registry, &undeclared)
        .unwrap()
        .allows_local());
}
