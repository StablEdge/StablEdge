//! `control.agent_event`：只发给声明了它且获授 `agent.events` 的已启用插件 Worker（7c 之前
//! 授予的不算，Q-169）；Worker 未运行时不拉起进程；每 Worker 节流；执行策略按 manifest 推导；插件文本截断。

use serde_json::json;

use super::*;
use crate::plugin_worker::broker::tests::test_broker;
use crate::plugin_worker::codes::PLUGIN_WORKER_NOT_RUNNING;
use crate::plugin_worker::control::AGENT_EVENT_MAX_PER_WINDOW;

const DECLARED: &str = "com.example.events";
const UNGRANTED: &str = "com.example.ungranted";
const SILENT: &str = "com.example.silent";
const DISABLED: &str = "com.example.disabled";
const WORKER: &str = "main";
const THREAD: &str = "thread-a";

fn manifest(host_only: &[&str], extra: Value) -> String {
    let mut worker = json!({
        "id": WORKER,
        "entrypoint": "payload/workers/main.js",
        "isolation": "sandboxed_plugin",
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10 },
        "host_only_methods": host_only
    });
    if let (Some(target), Some(fields)) = (worker.as_object_mut(), extra.as_object()) {
        target.extend(fields.clone());
    }
    json!({ "schema_version": 3, "workers": [worker] }).to_string()
}

fn install(root: &std::path::Path, plugin_id: &str, status: &str, manifest: &str) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES (?1,'1.0.0','test',?2,?3,'hash','sig','[]',1,1)",
            rusqlite::params![plugin_id, status, manifest],
        )
        .unwrap();
}

/// 走 Worker 页授予的写入本体，`granted_at` 自然不早于 Q-169 起点。
fn grant(root: &std::path::Path, plugin_id: &str) {
    crate::plugin_worker::grant_suspension::write_worker_permission_grant(
        root,
        plugin_id,
        WORKER,
        PERMISSION_AGENT_EVENTS,
        "{}",
        true,
    )
    .unwrap();
}

/// 7c 之前就在 Worker 页授予的旧行（`granted_at` 早于起点）。
fn grant_before_7c(root: &std::path::Path, plugin_id: &str) {
    open_user_db(root)
        .unwrap()
        .execute(
            "INSERT INTO plugin_worker_grant (
                 plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
             ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
            rusqlite::params![plugin_id, WORKER, PERMISSION_AGENT_EVENTS],
        )
        .unwrap();
}

/// (method, error_code)：审计按 audit_id upsert，一次调用一行。
fn audited(root: &std::path::Path, plugin_id: &str) -> Vec<(String, Option<String>)> {
    let conn = open_user_db(root).unwrap();
    let mut statement = conn
        .prepare("SELECT method, error_code FROM plugin_worker_audit WHERE plugin_id=?1")
        .unwrap();
    let rows = statement
        .query_map([plugin_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    rows
}

fn action_event() -> AgentEvent {
    AgentEvent {
        kind: AgentEventKind::ActionResult,
        thread_id: Some(THREAD.into()),
        stream_id: None,
        data: json!({ "action": "note.add", "applied": true }),
    }
}

#[tokio::test]
async fn only_declared_granted_enabled_workers_receive_events() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    let declared = manifest(&[METHOD_AGENT_EVENT], json!({}));
    install(root.path(), DECLARED, "enabled", &declared);
    install(root.path(), UNGRANTED, "enabled", &declared);
    install(root.path(), SILENT, "enabled", &manifest(&[], json!({})));
    install(root.path(), DISABLED, "disabled", &declared);
    for plugin_id in [DECLARED, SILENT, DISABLED] {
        grant(root.path(), plugin_id);
    }
    assert_eq!(agent_event_targets(&broker, DECLARED).len(), 1);
    for plugin_id in [UNGRANTED, SILENT, DISABLED, "com.example.missing"] {
        assert!(
            agent_event_targets(&broker, plugin_id).is_empty(),
            "{plugin_id}"
        );
        send_agent_event(&broker, plugin_id, &action_event()).await;
        assert!(audited(root.path(), plugin_id).is_empty(), "{plugin_id}");
    }

    send_agent_event(&broker, DECLARED, &action_event()).await;
    // 走了 broker：Worker 未运行，返回 NOT_RUNNING，不拉起进程。
    assert_eq!(
        audited(root.path(), DECLARED),
        [(
            METHOD_AGENT_EVENT.to_owned(),
            Some(PLUGIN_WORKER_NOT_RUNNING.to_owned())
        )]
    );
    assert!(
        !broker
            .has_plugin_process_for_test(DECLARED, "1.0.0", WORKER)
            .await
    );
}

/// Q-169：7c 之前授予的 `agent.events` 不算，重新授予后才收得到。
#[tokio::test]
async fn grants_from_before_7c_receive_nothing_until_granted_again() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    install(
        root.path(),
        DECLARED,
        "enabled",
        &manifest(&[METHOD_AGENT_EVENT], json!({})),
    );
    grant_before_7c(root.path(), DECLARED);
    assert!(agent_event_targets(&broker, DECLARED).is_empty());
    send_agent_event(&broker, DECLARED, &action_event()).await;
    assert!(audited(root.path(), DECLARED).is_empty());

    grant(root.path(), DECLARED);
    assert_eq!(agent_event_targets(&broker, DECLARED).len(), 1);
}

#[tokio::test]
async fn events_over_the_window_limit_are_not_sent() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    install(
        root.path(),
        DECLARED,
        "enabled",
        &manifest(&[METHOD_AGENT_EVENT], json!({})),
    );
    grant(root.path(), DECLARED);
    // 先把本窗口的额度用完（不经 broker，避免慢机器上发送耗时跨过窗口），再发一条。
    let throttle = &broker.control().agent_events;
    for _ in 0..AGENT_EVENT_MAX_PER_WINDOW {
        assert_eq!(throttle.admit(DECLARED, WORKER, Instant::now()), Some(0));
    }
    send_agent_event(&broker, DECLARED, &action_event()).await;
    assert!(audited(root.path(), DECLARED).is_empty());
}

#[test]
fn policy_follows_manifest_derivation() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    let cases = [
        (
            "com.example.sandbox",
            json!({}),
            WorkerExecutionPolicy::Sandbox,
        ),
        (
            "com.example.trusted",
            json!({ "execution_policy": "trusted" }),
            WorkerExecutionPolicy::Trusted,
        ),
        (
            "com.example.dev",
            json!({ "isolation": "dev_unrestricted", "execution_policy": "sandbox" }),
            WorkerExecutionPolicy::Unrestricted,
        ),
    ];
    for (plugin_id, extra, expected) in cases {
        let raw = manifest(&[METHOD_AGENT_EVENT], extra);
        install(root.path(), plugin_id, "enabled", &raw);
        grant(root.path(), plugin_id);
        let targets = agent_event_targets(&broker, plugin_id);
        let target = AgentEventTarget {
            plugin_version: "1.0.0".into(),
            worker_id: WORKER.into(),
            policy: expected,
        };
        assert_eq!(targets, [target], "{plugin_id}");
    }
}

#[test]
fn event_text_is_clipped() {
    let long = "界".repeat(MAX_EVENT_TEXT_CHARS + 5);
    assert_eq!(clip_event_text(&long).chars().count(), MAX_EVENT_TEXT_CHARS);
    assert_eq!(clip_event_text("note.add"), "note.add");
    assert_eq!(AgentEventKind::TurnStarted.as_str(), "turn_started");
    assert_eq!(AgentEventKind::ActionResult.as_str(), "action_result");
    assert_eq!(AgentEventKind::CaptureResult.as_str(), "capture_result");
}
