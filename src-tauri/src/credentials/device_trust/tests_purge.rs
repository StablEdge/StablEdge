//! 「重置应用」清受信设备凭证：只删当前账号在会话源站下的条目，其它条目原样保留。

use super::keys::{alias_key, token_key};
use super::tests::{issued, ORIGIN, TOKEN_A, TOKEN_B, USER};
use super::vault::{header_value, remember, AccountRef};
use super::*;
use crate::security::ApiKeyStore;

const BASE_URL: &str = "https://ub.example.test/api/v1";
const OTHER_USER: &str = "user-uuid-2";
const OTHER_ORIGIN: &str = "https://other.example.test";
const SESSION_KEY: &str = "tenant:p2_user:session";
const PROVIDER_KEY: &str = "openai";

fn account(login_name: Option<&'static str>) -> PurgeAccount<'static> {
    PurgeAccount {
        base_url: BASE_URL,
        user_uuid: USER,
        login_name,
    }
}

#[test]
fn reset_removes_current_account_trust_and_keeps_other_entries() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    remember(&vault, ORIGIN, OTHER_USER, &["alice"], issued(TOKEN_B));
    remember(&vault, OTHER_ORIGIN, USER, &["bob"], issued(TOKEN_B));
    vault.seed_raw(SESSION_KEY, "session-json");
    vault.seed_raw(PROVIDER_KEY, "sk-test");

    assert_eq!(purge_account(&vault, &account(Some(" bob "))).unwrap(), 2);

    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert!(!vault.has_raw_entry(&alias_key(ORIGIN, "bob")));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("bob"))),
        DEVICE_TRUST_REQUEST_SENTINEL
    );
    // 别的账号、别的源站、会话凭据与其它产品条目都还在。
    assert!(vault.has_raw_entry(&token_key(ORIGIN, OTHER_USER)));
    assert!(vault.has_raw_entry(&alias_key(ORIGIN, "alice")));
    assert!(vault.has_raw_entry(&token_key(OTHER_ORIGIN, USER)));
    assert!(vault.has_raw_entry(&alias_key(OTHER_ORIGIN, "bob")));
    assert!(vault.has_raw_entry(SESSION_KEY));
    assert!(vault.has_raw_entry(PROVIDER_KEY));
}

#[test]
fn reset_keeps_alias_that_points_to_another_account() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &[], issued(TOKEN_A));
    remember(&vault, ORIGIN, OTHER_USER, &["bob"], issued(TOKEN_B));

    assert_eq!(purge_account(&vault, &account(Some("bob"))).unwrap(), 1);

    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert!(vault.has_raw_entry(&alias_key(ORIGIN, "bob")));
    assert!(vault.has_raw_entry(&token_key(ORIGIN, OTHER_USER)));
}

#[test]
fn reset_keeps_case_variant_alias_of_another_account() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    remember(&vault, ORIGIN, OTHER_USER, &["Bob"], issued(TOKEN_B));

    assert_eq!(purge_account(&vault, &account(Some("bob"))).unwrap(), 2);

    assert!(!vault.has_raw_entry(&alias_key(ORIGIN, "bob")));
    assert!(vault.has_raw_entry(&alias_key(ORIGIN, "Bob")));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("Bob"))),
        TOKEN_B
    );
}

#[test]
fn reset_is_idempotent_and_skips_unusable_accounts() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    assert_eq!(purge_account(&vault, &account(Some("bob"))).unwrap(), 2);
    assert_eq!(purge_account(&vault, &account(Some("bob"))).unwrap(), 0);

    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let no_origin = PurgeAccount {
        base_url: "not a url",
        user_uuid: USER,
        login_name: Some("bob"),
    };
    let no_user = PurgeAccount {
        base_url: BASE_URL,
        user_uuid: "  ",
        login_name: Some("bob"),
    };
    assert_eq!(purge_account(&vault, &no_origin).unwrap(), 0);
    assert_eq!(purge_account(&vault, &no_user).unwrap(), 0);
    assert!(vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert!(vault.has_raw_entry(&alias_key(ORIGIN, "bob")));
}

#[test]
fn reset_without_login_name_still_removes_token() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));

    assert_eq!(purge_account(&vault, &account(None)).unwrap(), 1);

    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
    assert!(vault.has_raw_entry(&alias_key(ORIGIN, "bob")));
}
