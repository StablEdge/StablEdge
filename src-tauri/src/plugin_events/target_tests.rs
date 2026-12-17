//! `events.connect` 私网拦截：首连、重连都按 `host_net` 地址策略判定，拒绝时不发凭据、不建连接。

use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use tempfile::TempDir;
use tokio::sync::watch;

use super::guard_target;
use crate::plugin::codes::PLUGIN_HOST_NET_PRIVATE_TARGET;
use crate::plugin::host_net::{system_lookup, HostLookup, LookupResult};
use crate::plugin::host_permissions::HOST_PERMISSION_NET_LOCAL;
use crate::plugin::manifest::{PluginEventChannelKind, PluginEventChannelManifest};
use crate::plugin_events::{EventSpec, PluginEventService};
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::state::{AccountScope, AccountScopeSnapshot};
use crate::storage::db::user_schema::open_user_db;

const PLUGIN_ID: &str = "com.example.events";
const WORKER_ID: &str = "main";
const CHANNEL_ID: &str = "updates";
const PUBLIC_IP: Ipv4Addr = Ipv4Addr::new(93, 184, 216, 34);
const PRIVATE_IP: Ipv4Addr = Ipv4Addr::new(10, 0, 0, 5);
const LAN_IP: Ipv4Addr = Ipv4Addr::new(192, 168, 1, 10);
const METADATA_IP: Ipv4Addr = Ipv4Addr::new(169, 254, 169, 254);
/// 固定应答解析器预备的应答次数，够单个用例里的几次建连用。
const FIXED_ANSWERS: usize = 8;

/// 按顺序返回预设地址的解析器，并记录被调用次数（每次建连都应重新解析）。
pub(super) fn sequenced_lookup(answers: Vec<IpAddr>) -> (HostLookup, Arc<AtomicUsize>) {
    let queue = Arc::new(Mutex::new(answers.into_iter().collect::<VecDeque<_>>()));
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let lookup: HostLookup = Arc::new(
        move |_domain: String, port: u16| -> BoxFuture<'static, LookupResult> {
            counter.fetch_add(1, Ordering::SeqCst);
            let next = queue.lock().unwrap().pop_front();
            Box::pin(async move {
                next.map(|ip| vec![SocketAddr::new(ip, port)])
                    .ok_or_else(|| std::io::Error::other("no more answers"))
            })
        },
    );
    (lookup, calls)
}

fn fixed_lookup(ip: Ipv4Addr) -> HostLookup {
    sequenced_lookup(vec![IpAddr::V4(ip); FIXED_ANSWERS]).0
}

pub(super) fn fixture(url: &str, kind: PluginEventChannelKind) -> (TempDir, EventSpec) {
    let root = tempfile::tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    conn.execute(
        "INSERT INTO plugin_registry (
            plugin_id, version, source, status, manifest_json, package_hash,
            signature, permissions_json, installed_at, updated_at
         ) VALUES (?1,'1.0.0','test','enabled','{}','hash','sig','[]',1,1)",
        [PLUGIN_ID],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO plugin_event_channel (
            plugin_id, plugin_version, channel_id, worker_id, kind, operation, url,
            enabled, connection_state, created_at, updated_at
         ) VALUES (?1,'1.0.0',?2,?3,'websocket','events.consume',?4,1,'idle',1,1)",
        rusqlite::params![PLUGIN_ID, CHANNEL_ID, WORKER_ID, url],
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
        plugin_id: PLUGIN_ID.to_owned(),
        plugin_version: "1.0.0".to_owned(),
        channel: PluginEventChannelManifest {
            id: CHANNEL_ID.to_owned(),
            kind,
            worker: WORKER_ID.to_owned(),
            operation: "events.consume".to_owned(),
            url: url.to_owned(),
            credential_refs: Vec::new(),
            protocols: Vec::new(),
            default_enabled: true,
        },
        policy: WorkerExecutionPolicy::Sandbox,
    };
    (root, spec)
}

pub(super) fn set_net_local(spec: &EventSpec, granted: bool) {
    let conn = open_user_db(&spec.scope.user_root).unwrap();
    let revoked_at = (!granted).then_some(2_i64);
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
         ) VALUES (?1, ?2, ?3, '{}', 'sandbox', ?4, 1, ?5)
         ON CONFLICT(plugin_id, worker_id, permission, scope_id) DO UPDATE SET
           granted=excluded.granted, revoked_at=excluded.revoked_at",
        rusqlite::params![
            PLUGIN_ID,
            WORKER_ID,
            HOST_PERMISSION_NET_LOCAL,
            granted,
            revoked_at
        ],
    )
    .unwrap();
}

pub(super) fn service(root: &TempDir, lookup: HostLookup) -> Arc<PluginEventService> {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: "user".into(),
        user_hash: "hash".into(),
        user_root: root.path().to_path_buf(),
        ..Default::default()
    }));
    let tokens = Arc::new(crate::plugin_worker::token::WorkerTokenBroker::default());
    let keyring = Arc::new(crate::security::keyring::ApiKeyStore::new(
        "stabledge-test-plugin-events-target".to_owned(),
    ));
    let oauth = Arc::new(crate::plugin::oauth::PluginOAuthBroker::new(
        keyring.clone(),
        scope.clone(),
    ));
    let global = Arc::new(crate::global_worker::GlobalWorkerManager::new_scoped(
        scope.clone(),
        root.path().to_path_buf(),
        tokens.clone(),
        keyring.clone(),
        oauth.clone(),
        Arc::new(
            crate::plugin::workspace::PluginWorkspaceService::for_account_scope(scope.clone()),
        ),
    ));
    let worker_broker = Arc::new(crate::plugin_worker::HostWorkerBroker::new_scoped(
        scope.clone(),
        global,
        tokens,
    ));
    Arc::new(PluginEventService {
        account_scope: scope,
        worker_broker,
        keyring,
        oauth,
        lookup,
        tasks: Mutex::new(Default::default()),
    })
}

pub(super) fn assert_private_target(result: Result<impl Sized, String>, case: &str) {
    match result {
        Ok(_) => panic!("{case}: expected {PLUGIN_HOST_NET_PRIVATE_TARGET}"),
        Err(error) => assert!(
            error.starts_with(PLUGIN_HOST_NET_PRIVATE_TARGET),
            "{case}: {error}"
        ),
    }
}

#[tokio::test]
async fn local_targets_require_net_local_and_metadata_is_always_denied() {
    let cases = [
        ("wss://127.0.0.1/socket", None),
        ("wss://[::1]/socket", None),
        ("wss://10.1.2.3/socket", None),
        ("https://192.168.1.20/stream", None),
        ("wss://localhost/socket", Some(Ipv4Addr::LOCALHOST)),
        ("wss://api.localhost/socket", Some(Ipv4Addr::LOCALHOST)),
        ("wss://printer.local/socket", Some(LAN_IP)),
        ("wss://lan.example.com/socket", Some(PRIVATE_IP)),
    ];
    for (url, answer) in cases {
        let (_root, spec) = fixture(url, PluginEventChannelKind::Websocket);
        let lookup = fixed_lookup(answer.unwrap_or(PUBLIC_IP));
        assert_private_target(guard_target(&spec, &lookup).await, url);
        set_net_local(&spec, true);
        assert!(guard_target(&spec, &lookup).await.is_ok(), "{url}");
    }

    for (url, answer) in [
        ("wss://169.254.169.254/latest", PUBLIC_IP),
        ("wss://[fd00:ec2::254]/latest", PUBLIC_IP),
        ("wss://metadata.example.com/latest", METADATA_IP),
    ] {
        let (_root, spec) = fixture(url, PluginEventChannelKind::Websocket);
        set_net_local(&spec, true);
        assert_private_target(guard_target(&spec, &fixed_lookup(answer)).await, url);
    }

    let (_root, spec) = fixture(
        "wss://events.example.com/socket",
        PluginEventChannelKind::Websocket,
    );
    assert!(guard_target(&spec, &fixed_lookup(PUBLIC_IP)).await.is_ok());
}

/// 每次建连都重新解析与判定：第一次解析到公网放行，第二次（重连）解析到私网即拒绝。
#[tokio::test]
async fn every_connection_attempt_resolves_and_checks_again() {
    let (_root, spec) = fixture(
        "wss://events.example.com/socket",
        PluginEventChannelKind::Websocket,
    );
    let (lookup, calls) = sequenced_lookup(vec![IpAddr::V4(PUBLIC_IP), IpAddr::V4(PRIVATE_IP)]);
    assert!(guard_target(&spec, &lookup).await.is_ok());
    assert_private_target(guard_target(&spec, &lookup).await, "rebound to private");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

/// 被拒发生在解析凭据之前：凭据引用无效时，报的仍是地址拒绝而不是凭据错误。
#[tokio::test]
async fn denied_target_fails_before_credentials_are_resolved() {
    let (root, mut spec) = fixture("wss://10.0.0.1/socket", PluginEventChannelKind::Websocket);
    spec.channel.credential_refs = vec!["missing-credential".to_owned()];
    let events = service(&root, system_lookup());
    let (_cancel, mut receiver) = watch::channel(false);
    let mut failures = 0;
    assert_private_target(
        events
            .run_websocket(&spec, &mut receiver, &mut failures)
            .await,
        "websocket with credentials",
    );
}
