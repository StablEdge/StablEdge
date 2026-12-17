//! Host-owned long-lived plugin event connections.
//!
//! Workers remain passive RPC peers. The Host owns sockets, reconnect/backoff, account binding,
//! credential injection, and bounded event envelopes, then invokes the declared Worker operation.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::watch;
use uuid::Uuid;

use crate::plugin::manifest::{PluginEventChannelKind, PluginEventChannelManifest};
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy, WorkerInvokeRequest};
use crate::plugin_worker::HostWorkerBroker;
use crate::security::keyring::ApiKeyStore;
use crate::state::{AccountScope, AccountScopeSnapshot};
use crate::storage::db::user_db_pool::with_user_db_as;

mod inbox;
mod reconcile_scan;
mod transport;
mod worker_policy;
use inbox::{
    fail_inbox_delivery, finish_inbox_delivery, load_channel_state, mark_inbox_attempt,
    pending_inbox, prepare_inbox_delivery, update_channel_connection,
};

const RECONCILE_SECONDS: u64 = 15;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_EVENT_BYTES: usize = 1024 * 1024;
const MAX_BINARY_EVENT_BYTES: usize = 512 * 1024;
const MAX_SSE_BUFFER_BYTES: usize = MAX_EVENT_BYTES + 64 * 1024;
const MAX_INBOX_ITEMS_PER_CHANNEL: i64 = 1000;

pub struct PluginEventService {
    account_scope: Arc<AccountScope>,
    worker_broker: Arc<HostWorkerBroker>,
    keyring: Arc<ApiKeyStore>,
    oauth: Arc<crate::plugin::oauth::PluginOAuthBroker>,
    lookup: crate::plugin::host_net::HostLookup,
    tasks: Mutex<HashMap<String, EventTask>>,
}

struct EventTask {
    plugin_id: String,
    fingerprint: String,
    cancel: watch::Sender<bool>,
}

#[derive(Clone)]
struct EventSpec {
    scope: AccountScopeSnapshot,
    plugin_id: String,
    plugin_version: String,
    channel: PluginEventChannelManifest,
    policy: WorkerExecutionPolicy,
}

impl PluginEventService {
    pub fn new(
        account_scope: Arc<AccountScope>,
        worker_broker: Arc<HostWorkerBroker>,
        keyring: Arc<ApiKeyStore>,
        oauth: Arc<crate::plugin::oauth::PluginOAuthBroker>,
    ) -> Arc<Self> {
        Arc::new(Self {
            account_scope,
            worker_broker,
            keyring,
            oauth,
            lookup: crate::plugin::host_net::system_lookup(),
            tasks: Mutex::new(HashMap::new()),
        })
    }

    pub fn start(self: Arc<Self>) {
        crate::runtime::spawn_background(async move {
            loop {
                if let Err(error) = self.reconcile() {
                    tracing::warn!(%error, "failed to reconcile plugin event channels");
                }
                tokio::time::sleep(Duration::from_secs(RECONCILE_SECONDS)).await;
            }
        });
    }

    pub fn wake(self: &Arc<Self>) {
        let service = self.clone();
        crate::runtime::spawn_background(async move {
            if let Err(error) = service.reconcile() {
                tracing::warn!(%error, "failed to wake plugin event channels");
            }
        });
    }

    pub fn revoke_plugin(&self, plugin_id: &str) {
        if let Ok(mut tasks) = self.tasks.lock() {
            tasks.retain(|_, task| {
                if task.plugin_id == plugin_id {
                    let _ = task.cancel.send(true);
                    false
                } else {
                    true
                }
            });
        }
    }

    pub fn clear(&self) {
        if let Ok(mut tasks) = self.tasks.lock() {
            for (_, task) in tasks.drain() {
                let _ = task.cancel.send(true);
            }
        }
    }

    pub fn restart(self: &Arc<Self>) {
        self.clear();
        self.wake();
    }

    fn reconcile(self: &Arc<Self>) -> Result<(), String> {
        let scope = self.account_scope.snapshot();
        let desired = with_user_db_as(
            &scope.user_root,
            |conn| reconcile_scan::desired_channels(conn, &scope),
            |error| error.to_string(),
        )?;
        let desired_keys = desired.keys().cloned().collect::<HashSet<_>>();
        let mut tasks = self
            .tasks
            .lock()
            .map_err(|_| "PLUGIN_EVENT_TASKS_POISONED".to_owned())?;
        tasks.retain(|key, task| {
            let keep = desired_keys.contains(key)
                && desired
                    .get(key)
                    .is_some_and(|(fingerprint, _)| fingerprint == &task.fingerprint);
            if !keep {
                let _ = task.cancel.send(true);
            }
            keep
        });
        for (key, (fingerprint, spec)) in desired {
            if tasks.contains_key(&key) {
                continue;
            }
            let (cancel, receiver) = watch::channel(false);
            tasks.insert(
                key,
                EventTask {
                    plugin_id: spec.plugin_id.clone(),
                    fingerprint,
                    cancel,
                },
            );
            let service = self.clone();
            crate::runtime::spawn_background(async move {
                service.run_channel(spec, receiver).await;
            });
        }
        Ok(())
    }

    async fn run_channel(self: Arc<Self>, spec: EventSpec, mut cancel: watch::Receiver<bool>) {
        let (mut failures, mut last_event_id, backoff_until) =
            load_channel_state(&spec).unwrap_or((0, None, None));
        if let Some(remaining) = backoff_until
            .map(|until| until - chrono::Utc::now().timestamp())
            .filter(|seconds| *seconds > 0)
        {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(remaining as u64)) => {}
                _ = cancel.changed() => return,
            }
        }
        if let Err(error) = self.replay_pending(&spec).await {
            tracing::warn!(
                plugin_id = %spec.plugin_id,
                channel_id = %spec.channel.id,
                %error,
                "failed to replay plugin event inbox"
            );
        }
        loop {
            if *cancel.borrow() || !self.scope_is_current(&spec) {
                let _ = update_channel_connection(&spec, "idle", failures, None, None);
                return;
            }
            let _ = update_channel_connection(&spec, "connecting", failures, None, None);
            let outcome = match spec.channel.kind {
                PluginEventChannelKind::Sse => {
                    self.run_sse(&spec, &mut cancel, &mut failures, &mut last_event_id)
                        .await
                }
                PluginEventChannelKind::Websocket | PluginEventChannelKind::Webhook => {
                    self.run_websocket(&spec, &mut cancel, &mut failures).await
                }
            };
            if *cancel.borrow() || !self.scope_is_current(&spec) {
                let _ = update_channel_connection(&spec, "idle", failures, None, None);
                return;
            }
            failures = failures.saturating_add(1);
            let delay = reconnect_delay(failures);
            if let Err(error) = outcome {
                let _ = update_channel_connection(
                    &spec,
                    "backoff",
                    failures,
                    Some(chrono::Utc::now().timestamp() + delay.as_secs() as i64),
                    Some(error.split(':').next().unwrap_or(&error)),
                );
                tracing::warn!(
                    plugin_id = %spec.plugin_id,
                    channel_id = %spec.channel.id,
                    %error,
                    retry_seconds = delay.as_secs(),
                    "plugin event channel disconnected"
                );
            }
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = cancel.changed() => {}
            }
        }
    }

    async fn deliver(&self, spec: &EventSpec, event: Value) -> Result<(), String> {
        if !self.scope_is_current(spec) {
            return Err("PLUGIN_EVENT_ACCOUNT_SCOPE_CHANGED".to_owned());
        }
        let received_at = chrono::Utc::now().timestamp_millis();
        let event_id = event
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let params_json = json!({
            "channel_id": spec.channel.id,
            "kind": spec.channel.kind,
            "received_at": received_at,
            "event": event,
        })
        .to_string();
        let Some((event_id, params_json)) =
            prepare_inbox_delivery(spec, &event_id, &params_json, received_at)?
        else {
            return Ok(());
        };
        self.invoke_inbox(spec, &event_id, &params_json).await
    }

    async fn replay_pending(&self, spec: &EventSpec) -> Result<(), String> {
        for (event_id, params_json) in pending_inbox(spec, 100)? {
            self.invoke_inbox(spec, &event_id, &params_json).await?;
        }
        Ok(())
    }

    async fn invoke_inbox(
        &self,
        spec: &EventSpec,
        event_id: &str,
        params_json: &str,
    ) -> Result<(), String> {
        if !self.scope_is_current(spec) {
            return Err("PLUGIN_EVENT_ACCOUNT_SCOPE_CHANGED".to_owned());
        }
        mark_inbox_attempt(spec, event_id)?;
        let request = WorkerInvokeRequest {
            client_request_id: Some(format!(
                "event:{}:{}:{}",
                spec.plugin_id, spec.channel.id, event_id
            )),
            caller: self.caller(spec),
            service_id: None,
            method: spec.channel.operation.clone(),
            params_json: params_json.to_owned(),
            policy: spec.policy,
            timeout_ms: Some(120_000),
        };
        match self.worker_broker.invoke(request).await {
            Ok(_) => finish_inbox_delivery(spec, event_id, params_json),
            Err(error) => {
                let _ = fail_inbox_delivery(spec, event_id, &error);
                tracing::warn!(
                    plugin_id = %spec.plugin_id,
                    channel_id = %spec.channel.id,
                    %error,
                    "plugin event delivery failed"
                );
                Err(error)
            }
        }
    }

    fn caller(&self, spec: &EventSpec) -> WorkerCaller {
        WorkerCaller {
            plugin_id: spec.plugin_id.clone(),
            plugin_version: spec.plugin_version.clone(),
            worker_id: spec.channel.worker.clone(),
            worker_instance_id: format!("event:{}:{}", spec.plugin_id, spec.channel.id),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: None,
            stream_id: None,
            user_id: Some(spec.scope.user_id.clone()),
            origin: crate::plugin_worker::types::WorkerCallerOrigin::Event,
        }
    }

    fn scope_is_current(&self, spec: &EventSpec) -> bool {
        self.account_scope.snapshot().user_hash == spec.scope.user_hash
    }
}

fn reconnect_delay(failures: u32) -> Duration {
    Duration::from_secs((2_u64.saturating_pow(failures.min(8))).clamp(1, 300))
}

#[cfg(test)]
mod tests {
    use super::inbox::reconcile_event_channels;
    use super::*;
    use crate::plugin::manifest::PluginManifest;
    use crate::storage::db::user_schema::open_user_db;
    use tempfile::TempDir;

    fn persisted_spec() -> (TempDir, EventSpec) {
        let root = tempfile::tempdir().unwrap();
        let conn = open_user_db(root.path()).unwrap();
        conn.execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES ('com.example.events','1.0.0','test','enabled','{}','hash','sig','[]',1,1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO plugin_event_channel (
                plugin_id, plugin_version, channel_id, worker_id, kind, operation, url,
                enabled, connection_state, created_at, updated_at
             ) VALUES (
                'com.example.events','1.0.0','updates','main','sse','events.consume',
                'https://events.example.com/stream',1,'idle',1,1
             )",
            [],
        )
        .unwrap();
        let spec = EventSpec {
            scope: AccountScopeSnapshot {
                tenant_id: "tenant".to_owned(),
                user_id: "user".to_owned(),
                user_hash: "hash".to_owned(),
                user_root: root.path().to_path_buf(),
                ..Default::default()
            },
            plugin_id: "com.example.events".to_owned(),
            plugin_version: "1.0.0".to_owned(),
            channel: PluginEventChannelManifest {
                id: "updates".to_owned(),
                kind: PluginEventChannelKind::Sse,
                worker: "main".to_owned(),
                operation: "events.consume".to_owned(),
                url: "https://events.example.com/stream".to_owned(),
                credential_refs: Vec::new(),
                protocols: Vec::new(),
                default_enabled: true,
            },
            policy: WorkerExecutionPolicy::Sandbox,
        };
        (root, spec)
    }

    #[test]
    fn reconnect_backoff_is_bounded() {
        assert_eq!(reconnect_delay(1), Duration::from_secs(2));
        assert_eq!(reconnect_delay(100), Duration::from_secs(256));
    }

    #[test]
    fn websocket_credentials_are_checked_against_https_origin() {
        let url = url::Url::parse("wss://example.com/events").unwrap();
        let normalized = transport::credential_url(&url).unwrap();
        assert_eq!(normalized.as_str(), "https://example.com/events");
    }

    #[test]
    fn delivered_event_is_deduplicated_and_checkpoints_atomically() {
        let (_root, spec) = persisted_spec();
        let params = json!({
            "channel_id": "updates",
            "kind": "sse",
            "received_at": 10,
            "event": {"type":"message","id":"evt-1","data":{"ok":true}}
        })
        .to_string();
        assert!(prepare_inbox_delivery(&spec, "evt-1", &params, 10)
            .unwrap()
            .is_some());
        mark_inbox_attempt(&spec, "evt-1").unwrap();
        finish_inbox_delivery(&spec, "evt-1", &params).unwrap();
        assert!(prepare_inbox_delivery(&spec, "evt-1", &params, 11)
            .unwrap()
            .is_none());

        let conn = open_user_db(&spec.scope.user_root).unwrap();
        let checkpoint: Option<String> = conn
            .query_row(
                "SELECT last_event_id FROM plugin_event_channel
                 WHERE plugin_id=?1 AND channel_id=?2",
                rusqlite::params![spec.plugin_id, spec.channel.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(checkpoint.as_deref(), Some("evt-1"));
    }

    #[test]
    fn unchanged_channel_reconcile_does_not_rewrite_row() {
        let (root, spec) = persisted_spec();
        let mut manifest: PluginManifest = serde_json::from_value(json!({
            "schema_version": 3,
            "plugin_id": spec.plugin_id,
            "name": "Events",
            "version": spec.plugin_version,
            "minimum_app_version": "0.4.0",
            "contributions": {},
            "workers": [],
            "event_channels": [spec.channel],
            "requested_permissions": [],
            "required_services": [],
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        }))
        .unwrap();
        let conn = open_user_db(root.path()).unwrap();
        let updated_at = || {
            conn.query_row(
                "SELECT updated_at FROM plugin_event_channel
                 WHERE plugin_id=?1 AND channel_id='updates'",
                [&spec.plugin_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
        };
        reconcile_event_channels(&conn, &manifest).unwrap();
        assert_eq!(updated_at(), 1);

        manifest.event_channels[0].operation = "events.consume.v2".to_owned();
        reconcile_event_channels(&conn, &manifest).unwrap();
        assert!(updated_at() > 1);
    }

    #[test]
    fn failed_delivery_returns_to_persistent_pending_queue() {
        let (_root, spec) = persisted_spec();
        let params = json!({
            "channel_id": "updates",
            "kind": "sse",
            "received_at": 10,
            "event": {"type":"message","id":"evt-2","data":"payload"}
        })
        .to_string();
        prepare_inbox_delivery(&spec, "evt-2", &params, 10).unwrap();
        mark_inbox_attempt(&spec, "evt-2").unwrap();
        fail_inbox_delivery(&spec, "evt-2", "PLUGIN_WORKER_TIMEOUT:late").unwrap();
        assert_eq!(
            pending_inbox(&spec, 10).unwrap(),
            vec![("evt-2".to_owned(), params)]
        );
    }
}
