//! `flows.rs` 的测试：flow_id、手工回调核对、取消与顶掉（方案 C O1）。

use super::flows::manual_callback_matches;
use super::*;
use crate::host::oauth_flow::{flow_id_for_state, FlowFailure, ManualError};

#[derive(Default)]
struct MemoryStore {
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

/// 这些测试都不该走到换令牌。
struct UnreachableTransport;

impl OAuthTransport for UnreachableTransport {
    fn exchange<'a>(
        &'a self,
        _request: OAuthTokenRequest,
    ) -> OAuthFuture<'a, Result<OAuthTokenHttpResponse, OAuthTransportError>> {
        Box::pin(async {
            Err(OAuthTransportError {
                kind: OAuthTransportErrorKind::InvalidResponse,
                message: "unexpected token exchange".to_owned(),
            })
        })
    }
}

fn broker() -> (Arc<PluginOAuthBroker>, AccountScopeSnapshot) {
    let root = tempfile::tempdir().unwrap().keep();
    let snapshot = AccountScopeSnapshot {
        tenant_id: "tenant".to_owned(),
        user_id: "user".to_owned(),
        user_hash: "hash".to_owned(),
        user_root: root,
        ..Default::default()
    };
    let broker = PluginOAuthBroker::with_dependencies(
        Arc::new(AccountScope::new(snapshot.clone())),
        Arc::new(UnreachableTransport),
        Arc::new(MemoryStore::default()),
    );
    (Arc::new(broker), snapshot)
}

fn declaration() -> PluginCredentialManifest {
    serde_json::from_value(serde_json::json!({
        "id": "account",
        "label": "Account",
        "kind": "oauth2",
        "worker": "sync",
        "allowed_origins": ["https://api.example.com"],
        "injection": {
            "location": "header",
            "name": "authorization",
            "prefix": "Bearer "
        },
        "oauth2": {
            "authorization_endpoint": "https://auth.example.com/authorize",
            "token_endpoint": "https://auth.example.com/token",
            "client_id": "desktop",
            "callback_mode": "loopback",
            "response": {
                "access_token": "/data/access",
                "refresh_token": "/data/refresh",
                "expires_in": "/data/expires"
            }
        }
    }))
    .unwrap()
}

fn state_of(begun: &PluginFlowBegun) -> String {
    url::Url::parse(&begun.result.authorization_url)
        .unwrap()
        .query_pairs()
        .find(|(name, _)| name == "state")
        .map(|(_, value)| value.into_owned())
        .unwrap()
}

async fn begin(broker: &Arc<PluginOAuthBroker>, scope: &AccountScopeSnapshot) -> PluginFlowBegun {
    broker
        .begin_flow(scope, "plugin", "1.0.0", &declaration())
        .await
        .unwrap()
}

#[tokio::test]
async fn begin_flow_names_the_flow_by_the_state_hash_and_listens_on_loopback() {
    let (broker, scope) = broker();
    let begun = begin(&broker, &scope).await;
    let state = state_of(&begun);
    assert_eq!(begun.flow_id, flow_id_for_state(&state));
    assert!(!begun.flow_id.contains(&state));
    assert!(begun.redirect_uri.starts_with("http://127.0.0.1:"));
    assert!(begun.redirect_uri.ends_with(LOOPBACK_CALLBACK_PATH));
    assert_eq!(begun.result.callback_mode, "loopback");
    assert!(broker.has_pending(&scope, "plugin", "account").await);
}

#[tokio::test]
async fn complete_manual_rejects_unknown_flows_and_foreign_callbacks() {
    let (broker, scope) = broker();
    let begun = begin(&broker, &scope).await;
    let state = state_of(&begun);
    let redirect = begun.redirect_uri.clone();

    assert_eq!(
        broker
            .complete_manual("0000", &format!("{redirect}?state={state}&code=c"))
            .await,
        Err(ManualError::NotFound)
    );
    let wrong_port = redirect.replacen("127.0.0.1:", "127.0.0.1:1", 1);
    for pasted in [
        format!("{redirect}?state=other&code=c"),
        format!("{wrong_port}?state={state}&code=c"),
        format!(
            "{}?state={state}&code=c",
            redirect.replace("/callback", "/other")
        ),
        format!("{redirect}?state={state}&state={state}&code=c"),
        "not a url".to_owned(),
    ] {
        assert_eq!(
            broker.complete_manual(&begun.flow_id, &pasted).await,
            Err(ManualError::Invalid),
            "{pasted}"
        );
    }
    // 不收的粘贴不消费这次授权。
    assert!(broker.has_pending(&scope, "plugin", "account").await);
}

#[tokio::test]
async fn pasted_provider_error_finishes_the_flow_as_rejected() {
    let (broker, scope) = broker();
    let begun = begin(&broker, &scope).await;
    let state = state_of(&begun);
    let pasted = format!(
        "  {}?state={state}&error=access_denied\n",
        begun.redirect_uri
    );
    broker
        .complete_manual(&begun.flow_id, &pasted)
        .await
        .unwrap();
    let outcome = begun.done.await.unwrap();
    assert_eq!(
        outcome,
        Err(FlowFailure::new("PLUGIN_OAUTH_AUTHORIZATION_REJECTED"))
    );
    assert!(!broker.has_pending(&scope, "plugin", "account").await);
    assert_eq!(
        broker.complete_manual(&begun.flow_id, &pasted).await,
        Err(ManualError::NotFound)
    );
}

#[tokio::test]
async fn cancel_flow_drops_the_waiter_and_reports_unknown_flows() {
    let (broker, scope) = broker();
    let begun = begin(&broker, &scope).await;
    assert!(broker.cancel_flow(&begun.flow_id).await);
    assert!(begun.done.await.is_err());
    assert!(!broker.cancel_flow(&begun.flow_id).await);
    assert!(!broker.has_pending(&scope, "plugin", "account").await);
}

#[tokio::test]
async fn a_second_begin_replaces_the_first_flow() {
    let (broker, scope) = broker();
    let first = begin(&broker, &scope).await;
    let second = begin(&broker, &scope).await;
    assert_ne!(first.flow_id, second.flow_id);
    assert!(first.done.await.is_err());
    assert!(!broker.cancel_flow(&first.flow_id).await);
    assert!(broker.cancel_flow(&second.flow_id).await);
}

/// Q-268（用户已定）：custom_scheme 插件在纯终端也能发起，用户把浏览器跳到的 `stabledge://…`
/// 地址粘回来，校验和 deep-link 回调同一套（state、scheme、host、path、参数不重复）。
#[tokio::test]
async fn custom_scheme_flows_accept_the_pasted_deep_link_address() {
    use crate::plugin::manifest::PluginOAuthCallbackMode;

    let (broker, scope) = broker();
    let mut custom = declaration();
    custom.oauth2.as_mut().unwrap().callback_mode = PluginOAuthCallbackMode::CustomScheme;
    let begun = broker
        .begin_flow(&scope, "plugin", "1.0.0", &custom)
        .await
        .unwrap();
    assert_eq!(begun.redirect_uri, CUSTOM_CALLBACK_URI);
    assert_eq!(begun.result.callback_mode, "custom_scheme");
    let state = state_of(&begun);
    let redirect = begun.redirect_uri.clone();

    for pasted in [
        format!("{redirect}?state=other&code=c"),
        format!("stabledge://elsewhere/callback?state={state}&code=c"),
        format!("stabledge://plugin-oauth/other?state={state}&code=c"),
        format!("https://plugin-oauth/callback?state={state}&code=c"),
        format!("{redirect}?state={state}&state={state}&code=c"),
        format!("{redirect}?state={state}&code=a&code=b"),
    ] {
        assert_eq!(
            broker.complete_manual(&begun.flow_id, &pasted).await,
            Err(ManualError::Invalid),
            "{pasted}"
        );
    }
    assert!(broker.has_pending(&scope, "plugin", "account").await);

    // 对的地址收下（用授权方拒绝的回调，免得后台去换令牌）。
    let pasted = format!(" {redirect}?state={state}&error=access_denied\n");
    broker
        .complete_manual(&begun.flow_id, &pasted)
        .await
        .unwrap();
    assert_eq!(
        begun.done.await.unwrap(),
        Err(FlowFailure::new("PLUGIN_OAUTH_AUTHORIZATION_REJECTED"))
    );
    assert!(!broker.has_pending(&scope, "plugin", "account").await);
}

#[test]
fn manual_callback_matching_is_exact() {
    let redirect = "http://127.0.0.1:43123/plugin-oauth/callback";
    let base = "http://127.0.0.1:43123/plugin-oauth";
    let ok = |tail: &str| manual_callback_matches(&format!("{base}{tail}"), "s1", redirect);
    assert!(ok("/callback?state=s1&code=c"));
    assert!(ok("/callback?code=c&state=s1 "));
    assert!(ok("/callback?state=s1&error=access_denied"));
    assert!(!ok("/other?state=s1&code=c"));
    assert!(!ok("/callback?code=c"));
    assert!(!ok("/callback?state=s2&code=c"));
    assert!(!ok("/callback?state=s1&state=s1&code=c"));
    assert!(!ok("/callback?state=s1&code=a&code=b"));
    assert!(!ok("/callback?state=s1&code=c#frag"));
    let tail = "/plugin-oauth/callback?state=s1&code=c";
    assert!(manual_callback_matches(
        &format!(" http://127.0.0.1:43123{tail}"),
        "s1",
        redirect
    ));
    for origin in [
        "http://127.0.0.1:43124",
        "http://localhost:43123",
        "https://127.0.0.1:43123",
        "http://u@127.0.0.1:43123",
    ] {
        let pasted = format!("{origin}{tail}");
        assert!(
            !manual_callback_matches(&pasted, "s1", redirect),
            "{pasted}"
        );
    }
}
