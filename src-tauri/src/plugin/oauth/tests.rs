use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Default)]
struct MemoryStore {
    values: StdMutex<HashMap<String, String>>,
    fail_store: AtomicBool,
}

impl MemoryStore {
    fn key(scope: &AccountScopeSnapshot, plugin_id: &str, slot: &str) -> String {
        format!("{}:{}:{plugin_id}:{slot}", scope.tenant_id, scope.user_hash)
    }

    fn seed_session(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
        session: &PluginOAuthSession,
    ) {
        self.values.lock().unwrap().insert(
            Self::key(scope, plugin_id, &session_slot(credential_id)),
            serde_json::to_string(session).unwrap(),
        );
    }
}

impl PluginOAuthStore for MemoryStore {
    fn load(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, String> {
        Ok(self
            .values
            .lock()
            .unwrap()
            .get(&Self::key(scope, plugin_id, slot))
            .cloned())
    }

    fn store(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
        value: &str,
    ) -> Result<(), String> {
        if self.fail_store.load(Ordering::SeqCst) {
            return Err("persist failed".to_owned());
        }
        self.values
            .lock()
            .unwrap()
            .insert(Self::key(scope, plugin_id, slot), value.to_owned());
        Ok(())
    }

    fn delete(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<(), String> {
        self.values
            .lock()
            .unwrap()
            .remove(&Self::key(scope, plugin_id, slot));
        Ok(())
    }
}

struct MockTransport {
    calls: AtomicUsize,
    response: OAuthTokenHttpResponse,
}

impl OAuthTransport for MockTransport {
    fn exchange<'a>(
        &'a self,
        _request: OAuthTokenRequest,
    ) -> OAuthFuture<'a, Result<OAuthTokenHttpResponse, OAuthTransportError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let response = self.response.clone();
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            Ok(response)
        })
    }
}

fn scope() -> (Arc<AccountScope>, AccountScopeSnapshot) {
    let root = tempfile::tempdir().unwrap().keep();
    let snapshot = AccountScopeSnapshot {
        tenant_id: "tenant".to_owned(),
        user_id: "user".to_owned(),
        user_hash: "hash".to_owned(),
        user_root: root,
        ..Default::default()
    };
    (Arc::new(AccountScope::new(snapshot.clone())), snapshot)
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

fn expired_session() -> PluginOAuthSession {
    PluginOAuthSession {
        version: OAUTH_SESSION_VERSION,
        generation: 3,
        binding_hash: credential_binding_hash(&declaration()),
        access_token: "old-access".to_owned(),
        refresh_token: Some("old-refresh".to_owned()),
        token_type: Some("Bearer".to_owned()),
        expires_at: Some(crate::credentials::jwt::now_secs() - 1),
        saved_at: crate::credentials::jwt::now_secs() - 3600,
        reauth_required: false,
        last_error_code: None,
        metadata: BTreeMap::new(),
    }
}

#[test]
fn authorization_url_uses_s256_without_exposing_verifier() {
    let declaration = declaration();
    let oauth = declaration.oauth2.as_ref().unwrap();
    let verifier = random_urlsafe(64);
    let challenge = pkce_challenge(&verifier);
    let url = authorization_url(
        oauth,
        "http://127.0.0.1:43123/plugin-oauth/callback",
        "state-value",
        &challenge,
    )
    .unwrap();
    assert!(url.contains("code_challenge_method=S256"));
    assert!(url.contains("state=state-value"));
    assert!(!url.contains(&verifier));
}

#[test]
fn callback_target_accepts_custom_scheme_and_exact_loopback_only() {
    let custom = url::Url::parse(&format!("{CUSTOM_CALLBACK_URI}?code=a&state=b")).unwrap();
    assert!(validate_callback_target(&custom, CUSTOM_CALLBACK_URI).is_ok());

    let loopback =
        url::Url::parse("http://127.0.0.1:43123/plugin-oauth/callback?code=a&state=b").unwrap();
    assert!(
        validate_callback_target(&loopback, "http://127.0.0.1:43123/plugin-oauth/callback").is_ok()
    );
    assert!(
        validate_callback_target(&loopback, "http://127.0.0.1:43124/plugin-oauth/callback")
            .is_err()
    );
}

async fn exchange_against_mock_server(encoding: PluginOAuthTokenRequestEncoding) -> String {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let received = Arc::new(Mutex::new(String::new()));
    let received_clone = received.clone();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let mut buffer = [0_u8; 2048];
        loop {
            let read = stream.read(&mut buffer).await.unwrap();
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
            let Some(headers_end) = request.windows(4).position(|part| part == b"\r\n\r\n") else {
                continue;
            };
            let headers = String::from_utf8_lossy(&request[..headers_end]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if request.len() >= headers_end + 4 + content_length {
                break;
            }
        }
        *received_clone.lock().await = String::from_utf8(request).unwrap();
        let body = r#"{"data":{"access":"nested-access","refresh":"rotated","expires":"3600"}}"#;
        stream
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    });
    let mut oauth = declaration().oauth2.unwrap();
    oauth.token_endpoint = format!("http://{address}/token");
    oauth.token_request_encoding = encoding;
    let response = ReqwestOAuthTransport
        .exchange(OAuthTokenRequest {
            oauth: oauth.clone(),
            grant: OAuthGrant::RefreshToken {
                refresh_token: "refresh-value".to_owned(),
            },
            client_secret: None,
        })
        .await
        .unwrap();
    let session = parse_token_response(&oauth, response, None, "binding".to_owned()).unwrap();
    assert_eq!(session.access_token, "nested-access");
    assert_eq!(session.refresh_token.as_deref(), Some("rotated"));
    server.await.unwrap();
    let captured = received.lock().await.clone();
    captured
}

#[tokio::test]
async fn token_transport_supports_form_json_and_nested_json_pointers() {
    let form = exchange_against_mock_server(PluginOAuthTokenRequestEncoding::Form).await;
    assert!(form.contains("application/x-www-form-urlencoded"));
    assert!(form.contains("refresh_token=refresh-value"));

    let json = exchange_against_mock_server(PluginOAuthTokenRequestEncoding::Json).await;
    assert!(json.contains("application/json"));
    assert!(json.contains(r#""refresh_token":"refresh-value""#));
}

#[tokio::test]
async fn concurrent_expiry_triggers_one_refresh_and_persists_rotated_token() {
    let (account_scope, snapshot) = scope();
    let store = Arc::new(MemoryStore::default());
    store.seed_session(&snapshot, "plugin", "account", &expired_session());
    let transport = Arc::new(MockTransport {
        calls: AtomicUsize::new(0),
        response: OAuthTokenHttpResponse {
            status: 200,
            body: serde_json::json!({
                "data": {
                    "access": "new-access",
                    "refresh": "new-refresh",
                    "expires": 3600
                }
            }),
            retry_after_seconds: None,
        },
    });
    let broker = Arc::new(PluginOAuthBroker::with_dependencies(
        account_scope,
        transport.clone(),
        store.clone(),
    ));
    let declaration = Arc::new(declaration());
    let mut tasks = Vec::new();
    for _ in 0..16 {
        let broker = broker.clone();
        let declaration = declaration.clone();
        let snapshot = snapshot.clone();
        tasks.push(tokio::spawn(async move {
            broker
                .ensure_access_token(&snapshot, "plugin", &declaration, None, false)
                .await
                .unwrap()
                .access_token
        }));
    }
    for task in tasks {
        assert_eq!(task.await.unwrap(), "new-access");
    }
    assert_eq!(transport.calls.load(Ordering::SeqCst), 1);
    let stored = store
        .load(&snapshot, "plugin", &session_slot("account"))
        .unwrap()
        .unwrap();
    let stored: PluginOAuthSession = serde_json::from_str(&stored).unwrap();
    assert_eq!(stored.refresh_token.as_deref(), Some("new-refresh"));
    assert_eq!(stored.generation, 4);
}

#[tokio::test]
async fn persistence_failure_never_signs_out_rotated_access_token() {
    let (account_scope, snapshot) = scope();
    let store = Arc::new(MemoryStore::default());
    store.seed_session(&snapshot, "plugin", "account", &expired_session());
    store.fail_store.store(true, Ordering::SeqCst);
    let broker = PluginOAuthBroker::with_dependencies(
        account_scope,
        Arc::new(MockTransport {
            calls: AtomicUsize::new(0),
            response: OAuthTokenHttpResponse {
                status: 200,
                body: serde_json::json!({
                    "data": {
                        "access": "must-not-escape",
                        "refresh": "rotated",
                        "expires": 3600
                    }
                }),
                retry_after_seconds: None,
            },
        }),
        store.clone(),
    );
    let error = broker
        .ensure_access_token(&snapshot, "plugin", &declaration(), None, false)
        .await
        .expect_err("persist failure must reject lease");
    assert_eq!(error.code, "PLUGIN_OAUTH_KEYRING_FAILED");
    let stored = store
        .load(&snapshot, "plugin", &session_slot("account"))
        .unwrap()
        .unwrap();
    assert!(!stored.contains("must-not-escape"));
}

#[tokio::test]
async fn invalid_grant_marks_session_for_reauthorization() {
    let (account_scope, snapshot) = scope();
    let store = Arc::new(MemoryStore::default());
    store.seed_session(&snapshot, "plugin", "account", &expired_session());
    let broker = PluginOAuthBroker::with_dependencies(
        account_scope,
        Arc::new(MockTransport {
            calls: AtomicUsize::new(0),
            response: OAuthTokenHttpResponse {
                status: 400,
                body: serde_json::json!({
                    "error": "invalid_grant",
                    "error_description": "refresh token expired"
                }),
                retry_after_seconds: None,
            },
        }),
        store,
    );
    let error = broker
        .ensure_access_token(&snapshot, "plugin", &declaration(), None, false)
        .await
        .expect_err("invalid grant must fail");
    assert_eq!(error.code, "PLUGIN_OAUTH_REAUTH_REQUIRED");
    assert!(
        broker
            .status(&snapshot, "plugin", &declaration())
            .unwrap()
            .needs_reauthorization
    );
}
