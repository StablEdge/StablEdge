//! 中转测试的替身：内存钥匙串、脚本化 UB、记录等待的环境。不联网。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::http::{RelayCall, RelayReply, RelayTransport};
use super::*;

pub(super) const PLUGIN_ID: &str = "com.example.relay-plugin";
pub(super) const AUTHORIZE: &str = "https://auth.example.com/oauth/authorize";
pub(super) const REDIRECT: &str = "https://ub.example.com/api/v1/plugin-oauth/callback";
pub(super) const CLIENT_ID: &str = "relay-client";

#[derive(Default)]
pub(super) struct MemoryStore {
    values: StdMutex<HashMap<String, String>>,
}

impl PluginOAuthStore for MemoryStore {
    fn load(
        &self,
        _scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, String> {
        let key = format!("{plugin_id}:{slot}");
        Ok(self.values.lock().unwrap().get(&key).cloned())
    }

    fn store(
        &self,
        _scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
        value: &str,
    ) -> Result<(), String> {
        let key = format!("{plugin_id}:{slot}");
        self.values.lock().unwrap().insert(key, value.to_owned());
        Ok(())
    }

    fn delete(
        &self,
        _scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<(), String> {
        let key = format!("{plugin_id}:{slot}");
        self.values.lock().unwrap().remove(&key);
        Ok(())
    }
}

/// 中转凭据不该直连令牌端点。
pub(super) struct NoDirectTransport;

impl OAuthTransport for NoDirectTransport {
    fn exchange<'a>(
        &'a self,
        _request: OAuthTokenRequest,
    ) -> OAuthFuture<'a, Result<OAuthTokenHttpResponse, OAuthTransportError>> {
        Box::pin(async {
            Err(OAuthTransportError {
                kind: OAuthTransportErrorKind::InvalidResponse,
                message: "unexpected direct token exchange".to_owned(),
            })
        })
    }
}

/// 按路径排队的 UB 应答，记下每次请求。队列空了回 400（未知码），轮询随即了结，不会空转。
#[derive(Default)]
pub(super) struct ScriptedUb {
    replies: StdMutex<HashMap<&'static str, VecDeque<RelayReply>>>,
    calls: StdMutex<Vec<RelayCall>>,
}

impl ScriptedUb {
    pub(super) fn push(&self, path: &'static str, reply: RelayReply) {
        self.replies
            .lock()
            .unwrap()
            .entry(path)
            .or_default()
            .push_back(reply);
    }

    pub(super) fn calls_to(&self, path: &str) -> Vec<RelayCall> {
        let calls = self.calls.lock().unwrap();
        calls
            .iter()
            .filter(|call| call.path == path)
            .cloned()
            .collect()
    }

    pub(super) fn total_calls(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
}

impl RelayTransport for ScriptedUb {
    fn send(&self, call: RelayCall) -> OAuthFuture<'_, Result<RelayReply, String>> {
        let path = call.path;
        self.calls.lock().unwrap().push(call);
        let reply = self
            .replies
            .lock()
            .unwrap()
            .get_mut(path)
            .and_then(VecDeque::pop_front)
            .unwrap_or_else(|| fail(400, 6499, "UNSCRIPTED", serde_json::json!({}), None));
        Box::pin(async move { Ok(reply) })
    }
}

/// 测试环境：连接即给 [`ScriptedUb`]，复核给固定声明，等待只记时长（`hold` 时一直等到被停）。
pub(super) struct TestEnv {
    pub(super) ub: Arc<ScriptedUb>,
    pub(super) declaration: PluginCredentialManifest,
    pub(super) hold: bool,
    pub(super) connects: AtomicUsize,
    pub(super) sleeps: StdMutex<Vec<Duration>>,
}

impl TestEnv {
    pub(super) fn sleeps(&self) -> Vec<u64> {
        let sleeps = self.sleeps.lock().unwrap();
        sleeps.iter().map(Duration::as_secs).collect()
    }

    pub(super) fn connects(&self) -> usize {
        self.connects.load(Ordering::SeqCst)
    }
}

impl RelayEnv for TestEnv {
    fn connect(&self) -> OAuthFuture<'_, Result<Arc<dyn RelayTransport>, PluginOAuthError>> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        let transport: Arc<dyn RelayTransport> = self.ub.clone();
        Box::pin(async move { Ok(transport) })
    }

    fn recheck(
        &self,
        _scope: &AccountScopeSnapshot,
        _plugin_id: &str,
        _plugin_version: &str,
        _credential_id: &str,
    ) -> Result<PluginCredentialManifest, String> {
        Ok(self.declaration.clone())
    }

    fn sleep(&self, duration: Duration) -> OAuthFuture<'_, ()> {
        self.sleeps.lock().unwrap().push(duration);
        if self.hold {
            return Box::pin(std::future::pending());
        }
        Box::pin(tokio::task::yield_now())
    }
}

pub(super) fn declaration(oauth: Value) -> PluginCredentialManifest {
    serde_json::from_value(serde_json::json!({
        "id": "account",
        "label": "Account",
        "kind": "oauth2",
        "worker": "sync",
        "allowed_origins": ["https://api.example.com"],
        "injection": {"location": "header", "name": "authorization", "prefix": "Bearer "},
        "oauth2": oauth
    }))
    .unwrap()
}

pub(super) fn relay_declaration() -> PluginCredentialManifest {
    declaration(serde_json::json!({
        "authorization_endpoint": AUTHORIZE,
        "token_endpoint": "https://auth.example.com/oauth/token",
        "scopes": ["files.read"],
        "callback_mode": "https_relay",
        "authorization_params": {"prompt": "consent"},
        "response": {"metadata": {"account_name": "/user/name"}}
    }))
}

pub(super) struct Harness {
    pub(super) broker: Arc<PluginOAuthBroker>,
    pub(super) scope: AccountScopeSnapshot,
    pub(super) env: Arc<TestEnv>,
}

impl Harness {
    pub(super) fn new(hold: bool) -> Self {
        let snapshot = AccountScopeSnapshot {
            tenant_id: "tenant".to_owned(),
            user_id: "user".to_owned(),
            user_hash: "hash".to_owned(),
            user_root: tempfile::tempdir().unwrap().keep(),
            ..Default::default()
        };
        let broker = PluginOAuthBroker::with_dependencies(
            Arc::new(AccountScope::new(snapshot.clone())),
            Arc::new(NoDirectTransport),
            Arc::new(MemoryStore::default()),
        );
        let env = Arc::new(TestEnv {
            ub: Arc::new(ScriptedUb::default()),
            declaration: relay_declaration(),
            hold,
            connects: AtomicUsize::new(0),
            sleeps: StdMutex::new(Vec::new()),
        });
        broker.set_relay_env(env.clone());
        Self {
            broker: Arc::new(broker),
            scope: snapshot,
            env,
        }
    }

    pub(super) fn ub(&self) -> &ScriptedUb {
        &self.env.ub
    }

    pub(super) async fn begin(&self) -> Result<PluginFlowBegun, PluginOAuthError> {
        let declaration = self.env.declaration.clone();
        self.broker
            .begin_flow(&self.scope, PLUGIN_ID, "1.0.0", &declaration)
            .await
    }
}

pub(super) fn ok(data: Value) -> RelayReply {
    reply(
        200,
        serde_json::json!({"code": 0, "message": "ok", "data": data}),
        None,
    )
}

pub(super) fn fail(
    status: u16,
    code: i64,
    error: &str,
    details: Value,
    retry_after: Option<u64>,
) -> RelayReply {
    let data = serde_json::json!({"error": error, "request_id": "req-1", "details": details});
    let body = serde_json::json!({"code": code, "message": error, "data": data});
    reply(status, body, retry_after)
}

fn reply(status: u16, body: Value, retry_after: Option<u64>) -> RelayReply {
    RelayReply {
        status,
        retry_after,
        body: serde_json::to_vec(&body).unwrap(),
    }
}

pub(super) fn config(pkce: bool) -> RelayReply {
    ok(serde_json::json!({
        "enabled": true,
        "redirect_uri": REDIRECT,
        "client_id": CLIENT_ID,
        "authorization_endpoint": AUTHORIZE,
        "pkce": pkce
    }))
}

pub(super) fn begun(expires_in: u64) -> RelayReply {
    ok(serde_json::json!({"expires_in": expires_in}))
}

/// 授权页上的某个参数。
pub(super) fn query_param(url: &str, name: &str) -> Option<String> {
    url::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/// 等这次授权了结（最多 5 秒）。
pub(super) async fn outcome(begun: PluginFlowBegun) -> Result<(), String> {
    match tokio::time::timeout(Duration::from_secs(5), begun.done).await {
        Ok(Ok(Ok(()))) => Ok(()),
        Ok(Ok(Err(failure))) => Err(failure.code),
        Ok(Err(_)) => Err("closed".to_owned()),
        Err(_) => Err("timeout".to_owned()),
    }
}
