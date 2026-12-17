//! `callback_mode: "https_relay"` 的清单解析与校验。

use super::*;

fn relay_manifest(oauth: serde_json::Value) -> PluginManifest {
    let mut value = super::tests::v3_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "net.fetch",
            "worker": "main",
            "scope": {"domains": ["api.example.com"], "methods": ["GET"]}
        }));
    value["credentials"] = serde_json::json!([{
        "id": "account",
        "label": "Example account",
        "kind": "oauth2",
        "worker": "main",
        "allowed_origins": ["https://api.example.com"],
        "injection": {"location": "header", "name": "authorization", "prefix": "Bearer "},
        "oauth2": oauth
    }]);
    serde_json::from_value(value).unwrap()
}

fn relay_oauth() -> serde_json::Value {
    serde_json::json!({
        "authorization_endpoint": "https://auth.example.com/oauth/authorize",
        "token_endpoint": "https://auth.example.com/oauth/token",
        "scopes": ["files.read"],
        "callback_mode": "https_relay",
        "response": {"metadata": {"account_name": "/user/name"}}
    })
}

fn rejected(manifest: &PluginManifest) -> bool {
    matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("credentials"))
    )
}

#[test]
fn https_relay_parses_without_client_id_and_validates() {
    let manifest = relay_manifest(relay_oauth());
    assert!(manifest.validate().is_ok());
    let oauth = manifest.credentials[0].oauth2.as_ref().unwrap();
    assert_eq!(oauth.callback_mode, PluginOAuthCallbackMode::HttpsRelay);
    assert!(oauth.client_id.is_empty());
    assert_eq!(
        serde_json::to_value(PluginOAuthCallbackMode::HttpsRelay).unwrap(),
        "https_relay"
    );
}

#[test]
fn https_relay_rejects_fields_owned_by_the_relay() {
    let overrides = [
        ("client_id", serde_json::json!("desktop-client")),
        ("client_auth", serde_json::json!("client_secret_post")),
        ("token_params", serde_json::json!({"audience": "api"})),
        (
            "revoke_endpoint",
            serde_json::json!("https://auth.example.com/oauth/revoke"),
        ),
        (
            "response",
            serde_json::json!({"access_token": "/data/token"}),
        ),
        (
            "response",
            serde_json::json!({"metadata": {"client_id": "/client"}}),
        ),
        ("token_method", serde_json::json!("get")),
        (
            "authorization_endpoint",
            serde_json::json!("http://auth.example.com/oauth/authorize"),
        ),
    ];
    for (field, value) in overrides {
        let mut oauth = relay_oauth();
        oauth[field] = value;
        assert!(
            rejected(&relay_manifest(oauth)),
            "{field} should be rejected"
        );
    }
}

#[test]
fn other_callback_modes_still_require_client_id() {
    let mut oauth = relay_oauth();
    oauth["callback_mode"] = serde_json::json!("loopback");
    assert!(rejected(&relay_manifest(oauth.clone())));
    oauth["client_id"] = serde_json::json!("desktop-client");
    assert!(relay_manifest(oauth).validate().is_ok());
}
