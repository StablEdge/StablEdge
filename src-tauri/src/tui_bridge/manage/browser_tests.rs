use std::collections::BTreeSet;

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::codes as bridge_codes;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

const PASSWORD: &str = "  pa55 with spaces  ";

fn summary() -> BrowserCredentialSummary {
    BrowserCredentialSummary {
        id: "row-1".to_owned(),
        domain: "example.test".to_owned(),
        username: "someone".to_owned(),
        owner: "user".to_owned(),
        verified: true,
        updated_at: 42,
    }
}

#[test]
fn every_browser_method_is_routed_here() {
    for method in [
        methods::CREDENTIALS_LIST,
        methods::CREDENTIALS_UPSERT,
        methods::CREDENTIALS_DELETE,
        methods::SETTINGS_GET,
        methods::SETTINGS_SET,
        methods::LOGIN_CHOICES_CLEAR,
    ] {
        assert!(handles(method), "{method}");
    }
    assert!(!handles("browser.tabs.list"));
    assert!(!handles("agent_browser.open"));
    assert!(!handles("cli.login.start"));
}

#[tokio::test]
async fn destructive_methods_need_confirm_before_anything_else() {
    for method in [methods::CREDENTIALS_DELETE, methods::LOGIN_CHOICES_CLEAR] {
        let error = dispatch(method, &json!({"id": "row-1"})).await.unwrap_err();
        assert_eq!(
            error.code,
            manage_codes::MANAGE_CONFIRM_REQUIRED,
            "{method}"
        );
    }
    assert!(!needs_confirm(methods::CREDENTIALS_UPSERT));
    assert!(!needs_confirm(methods::SETTINGS_SET));
}

#[test]
fn owner_defaults_to_user_and_rejects_anything_else() {
    assert_eq!(owner_param(&json!({})).unwrap(), "user");
    assert_eq!(owner_param(&json!({"owner": null})).unwrap(), "user");
    assert_eq!(owner_param(&json!({"owner": "agent"})).unwrap(), "agent");
    for bad in [json!({"owner": "root"}), json!({"owner": 1})] {
        assert_eq!(owner_param(&bad).unwrap_err().code, codes::OWNER_INVALID);
    }
}

#[test]
fn passwords_are_taken_verbatim_and_never_empty() {
    let password = password_param(&json!({"password": PASSWORD})).unwrap();
    assert_eq!(password.as_str(), PASSWORD);
    for bad in [json!({}), json!({"password": ""}), json!({"password": 5})] {
        assert_eq!(
            password_param(&bad).unwrap_err().code,
            bridge_codes::BAD_REQUEST
        );
    }
}

#[test]
fn blank_ids_mean_create() {
    assert_eq!(id_param(&json!({})).unwrap(), None);
    assert_eq!(id_param(&json!({"id": "  "})).unwrap(), None);
    assert_eq!(id_param(&json!({"id": " row-1 "})).unwrap(), Some("row-1"));
    assert_eq!(
        id_param(&json!({"id": 3})).unwrap_err().code,
        bridge_codes::BAD_REQUEST
    );
}

#[test]
fn items_are_snake_case_without_secrets() {
    let view = item_view(&summary());
    let keys: BTreeSet<&str> = view
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    let expected: BTreeSet<&str> = [
        "id",
        "domain",
        "username",
        "owner",
        "verified",
        "updated_at",
    ]
    .into();
    assert_eq!(keys, expected);
    assert_eq!(items_view(&[summary()])[0], view);
}

#[test]
fn unavailable_vaults_get_their_own_code() {
    for code in [vault_codes::DB_OPEN_FAILED, vault_codes::CRYPTO_FAILED] {
        let error = vault_error(SerializableError::new(code, "keyring offline"));
        assert_eq!(error.code, codes::VAULT_UNAVAILABLE);
        assert!(!error.message.contains("keyring offline"));
    }
    let gone = vault_error(SerializableError::new(vault_codes::NOT_FOUND, "x"));
    assert_eq!(gone.code, vault_codes::NOT_FOUND);
}

#[test]
fn unknown_login_modes_are_reported_with_the_value() {
    assert_eq!(
        mode_param(&json!({"login_mode": "ask"})).unwrap(),
        crate::agent_browser::settings::LoginMode::Ask
    );
    let error = mode_param(&json!({"login_mode": "always"})).unwrap_err();
    assert_eq!(error.code, codes::MODE_INVALID);
    assert!(error
        .detail
        .params
        .contains(&("mode".to_owned(), "always".to_owned())));
    assert_eq!(
        mode_param(&json!({})).unwrap_err().code,
        bridge_codes::BAD_REQUEST
    );
}
