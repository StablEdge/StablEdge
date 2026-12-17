//! Worker 入口 `host.net.fetch` 的地址策略用例：net.local 授权前后对回环与云元数据的处理。

use super::tests::scoped_manager;
use super::*;

const NET_PLUGIN_ID: &str = "example.net-worker";
const NET_WORKER_ID: &str = "main";

fn register_net_worker(root: &std::path::Path, permissions: &[&str]) {
    let manifest: crate::plugin::manifest::PluginManifest = serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": NET_PLUGIN_ID,
        "name": "Net Worker",
        "version": "1.0.0",
        "minimum_app_version": "0.4.5",
        "workers": [{
            "id": NET_WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest");
    crate::plugin::registry::PluginRegistry::new(root.to_path_buf())
        .upsert(&manifest, "developer", "enabled", "hash", &[])
        .expect("register plugin");
    let conn = crate::storage::db::user_schema::open_user_db(root).expect("user db");
    for permission in permissions {
        conn.execute(
            "INSERT INTO plugin_worker_grant (
                plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
             ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
            rusqlite::params![NET_PLUGIN_ID, NET_WORKER_ID, permission],
        )
        .expect("grant");
    }
}

async fn worker_fetch(
    manager: &GlobalWorkerManager,
    url: &str,
) -> Result<serde_json::Value, String> {
    let caller = crate::plugin_worker::types::WorkerCaller {
        plugin_id: NET_PLUGIN_ID.to_owned(),
        plugin_version: "1.0.0".to_owned(),
        worker_id: NET_WORKER_ID.to_owned(),
        worker_instance_id: "instance".to_owned(),
        workspace_id: None,
        workspace_instance_id: None,
        snapshot_version: None,
        skill_name: None,
        thread_id: None,
        stream_id: None,
        user_id: None,
        origin: Default::default(),
    };
    let request = rpc::WorkerHostRequest {
        jsonrpc: "2.0".to_owned(),
        id: Some("1".to_owned()),
        method: "host.net.fetch".to_owned(),
        params: json!({ "url": url, "response_type": "text", "timeout_ms": 2000 }),
    };
    let tokens = WorkerTokenBroker::default();
    host_calls::dispatch_host_request(Some((&tokens, &caller, manager, false)), &request).await
}

/// Worker 入口：只有 net.fetch 时拒绝回环地址且不发起连接；再授予 net.local 后放行。
#[tokio::test]
async fn worker_net_fetch_requires_net_local_for_loopback_targets() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/health", listener.local_addr().unwrap());

    register_net_worker(dir.path(), &["net.fetch"]);
    let denied = worker_fetch(&manager, &url).await.unwrap_err();
    assert!(
        denied.starts_with(crate::plugin::codes::PLUGIN_HOST_NET_PRIVATE_TARGET),
        "{denied}"
    );
    let metadata = worker_fetch(&manager, "http://169.254.169.254/latest").await;
    assert!(metadata
        .unwrap_err()
        .starts_with(crate::plugin::codes::PLUGIN_HOST_NET_PRIVATE_TARGET));

    let conn = crate::storage::db::user_schema::open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
         ) VALUES (?1, ?2, 'net.local', '{}', 'sandbox', 1, 0)",
        rusqlite::params![NET_PLUGIN_ID, NET_WORKER_ID],
    )
    .unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 1024];
        let _ = socket.read(&mut buf).await;
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            .await
            .unwrap();
    });
    let allowed = worker_fetch(&manager, &url)
        .await
        .expect("net.local granted");
    assert_eq!(allowed["status"], 200);
    assert_eq!(allowed["body"], "ok");
    let metadata = worker_fetch(&manager, "http://169.254.169.254/latest").await;
    assert!(metadata
        .unwrap_err()
        .starts_with(crate::plugin::codes::PLUGIN_HOST_NET_PRIVATE_TARGET));
}
