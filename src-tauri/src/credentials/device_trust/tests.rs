//! 条目名、keyring 读写与 body 剔除的单测。keyring 一律用内存替身，不碰系统钥匙串。

use super::body::{is_success, login_user, take_issued, Issued};
use super::keys::{
    alias_key, normalize_login_name, normalize_origin, token_key, ALIAS_KEY_PREFIX,
    TOKEN_KEY_PREFIX,
};
use super::vault::{forget, header_value, is_acceptable_token, remember, AccountRef, TrustVault};
use super::*;
use crate::security::ApiKeyStore;
use serde_json::json;

pub(super) const ORIGIN: &str = "https://ub.example.test";
pub(super) const USER: &str = "user-uuid-1";
pub(super) const TOKEN_A: &str = "dt1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
pub(super) const TOKEN_B: &str = "dt1.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

pub(super) fn issued(token: &str) -> Issued {
    Issued {
        token: token.to_string(),
        expires_at: Some("2027-01-12T00:00:00Z".to_string()),
    }
}

#[test]
fn origin_is_normalized_and_non_http_rejected() {
    assert_eq!(
        normalize_origin("HTTPS://UB.Example.Test/api/v1/").as_deref(),
        Some(ORIGIN)
    );
    assert_eq!(
        normalize_origin("http://10.0.0.1:8080/api/v1").as_deref(),
        Some("http://10.0.0.1:8080")
    );
    assert!(normalize_origin("").is_none());
    assert!(normalize_origin("file:///etc/passwd").is_none());
    assert!(normalize_origin("not a url").is_none());
}

#[test]
fn login_name_is_trimmed_case_preserved() {
    assert_eq!(normalize_login_name("  Bob ").as_deref(), Some("Bob"));
    assert!(normalize_login_name("   ").is_none());
}

#[test]
fn case_variant_login_names_get_distinct_lowercase_alias_keys() {
    let upper = alias_key(ORIGIN, "Alice");
    let lower = alias_key(ORIGIN, "alice");
    assert_ne!(upper, lower);
    // Windows 凭据管理器按不区分大小写比较 TargetName，条目名只差大小写也会撞。
    assert!(!upper.eq_ignore_ascii_case(&lower));
    for key in [&upper, &lower, &token_key(ORIGIN, USER)] {
        assert!(!key.chars().any(char::is_uppercase), "{key}");
    }
}

#[test]
fn case_variant_logins_resolve_to_their_own_accounts() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["Alice"], issued(TOKEN_A));
    remember(&vault, ORIGIN, "user-uuid-2", &["alice"], issued(TOKEN_B));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName(" Alice "))),
        TOKEN_A
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("alice"))),
        TOKEN_B
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("ALICE"))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
}

#[test]
fn keys_are_prefixed_hashes_without_plaintext() {
    let token = token_key(ORIGIN, USER);
    let alias = alias_key(ORIGIN, "bob");
    assert!(token.starts_with(TOKEN_KEY_PREFIX));
    assert!(alias.starts_with(ALIAS_KEY_PREFIX));
    assert!(!token.contains(USER) && !alias.contains("bob") && !alias.contains("example"));
    assert_ne!(
        token_key(ORIGIN, USER),
        token_key("https://other.test", USER)
    );
    assert_ne!(token_key(ORIGIN, USER), token_key(ORIGIN, "user-uuid-2"));
}

#[test]
fn header_is_request_sentinel_without_credential() {
    let vault = ApiKeyStore::in_memory();
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("bob"))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
    assert_eq!(
        header_value(&vault, ORIGIN, None),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
}

#[test]
fn header_is_stored_credential_by_login_name_or_uuid() {
    let vault = ApiKeyStore::in_memory();
    assert!(remember(
        &vault,
        ORIGIN,
        USER,
        &["Bob", "13800000000"],
        issued(TOKEN_A)
    ));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName(" Bob "))),
        TOKEN_A
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("13800000000"))),
        TOKEN_A
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_A
    );
    // 别的服务器、别的账号拿不到这张凭证。
    assert_eq!(
        header_value(
            &vault,
            "https://other.test",
            Some(AccountRef::LoginName("Bob"))
        ),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("alice"))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
}

#[test]
fn remember_overwrites_previous_credential() {
    let vault = ApiKeyStore::in_memory();
    assert!(remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A)));
    assert!(remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_B)));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("bob"))),
        TOKEN_B
    );
}

#[test]
fn accounts_on_one_device_keep_separate_credentials() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    remember(&vault, ORIGIN, "user-uuid-2", &["alice"], issued(TOKEN_B));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("bob"))),
        TOKEN_A
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("alice"))),
        TOKEN_B
    );
}

#[test]
fn malformed_or_unowned_credentials_are_not_stored() {
    let vault = ApiKeyStore::in_memory();
    assert!(!remember(&vault, ORIGIN, "", &["bob"], issued(TOKEN_A)));
    assert!(!remember(
        &vault,
        ORIGIN,
        USER,
        &["bob"],
        issued("dt1.has space")
    ));
    assert!(!remember(
        &vault,
        ORIGIN,
        USER,
        &["bob"],
        issued(&"x".repeat(MAX_TOKEN_LEN + 1))
    ));
    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert!(is_acceptable_token(TOKEN_A));
    assert!(!is_acceptable_token("line\nbreak"));
}

#[test]
fn corrupt_keyring_record_falls_back_to_sentinel() {
    let vault = ApiKeyStore::in_memory();
    vault.seed_raw(&token_key(ORIGIN, USER), "not json");
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
}

#[test]
fn forget_removes_only_that_account() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    remember(&vault, ORIGIN, "user-uuid-2", &["alice"], issued(TOKEN_B));
    forget(&vault, ORIGIN, USER);
    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("bob"))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("alice"))),
        TOKEN_B
    );
}

#[test]
fn stored_record_keeps_expiry_for_diagnostics() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &[], issued(TOKEN_A));
    let raw = vault.get(&token_key(ORIGIN, USER)).unwrap().unwrap();
    let record: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(record["token"], TOKEN_A);
    assert_eq!(record["expiresAt"], "2027-01-12T00:00:00Z");
}

#[test]
fn take_issued_strips_fields_from_data_and_top_level() {
    let mut body = json!({
        "code": 0,
        "data": { "access_token": "uat", RESPONSE_TOKEN_FIELD: TOKEN_A, RESPONSE_EXPIRES_FIELD: "2027-01-12T00:00:00Z" },
        RESPONSE_TOKEN_FIELD: TOKEN_B
    });
    let taken = take_issued(&mut body).expect("issued");
    assert_eq!(taken.token, TOKEN_A);
    assert_eq!(taken.expires_at.as_deref(), Some("2027-01-12T00:00:00Z"));
    let text = body.to_string();
    assert!(!text.contains(RESPONSE_TOKEN_FIELD) && !text.contains(RESPONSE_EXPIRES_FIELD));
    assert!(!text.contains(TOKEN_A) && !text.contains(TOKEN_B));
    assert_eq!(body["data"]["access_token"], "uat");
}

#[test]
fn take_issued_without_fields_leaves_body_untouched() {
    let original = json!({ "code": 0, "data": { "access_token": "uat" } });
    let mut body = original.clone();
    assert!(take_issued(&mut body).is_none());
    assert_eq!(body, original);
}

#[test]
fn issued_debug_never_prints_the_token() {
    assert!(!format!("{:?}", issued(TOKEN_A)).contains(TOKEN_A));
}

#[test]
fn success_and_login_user_follow_envelope_rules() {
    assert!(is_success(200, &json!({ "code": 0, "data": {} })));
    assert!(is_success(200, &json!({ "access_token": "bare" })));
    assert!(!is_success(200, &json!({ "code": 4201 })));
    assert!(!is_success(429, &json!({ "code": 4222 })));
    let body = json!({ "code": 0, "data": { "user": { "uuid": USER, "username": "Bob" } } });
    assert_eq!(
        login_user(&body),
        (Some(USER.to_string()), Some("Bob".to_string()))
    );
    assert_eq!(login_user(&json!({ "code": 0, "data": {} })), (None, None));
}
