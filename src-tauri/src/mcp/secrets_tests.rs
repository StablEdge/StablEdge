//! `oauth:` 命名空间与 `delete_all` 清理（P2b）：只有宿主入口能读写 OAuth slot，
//! 用户命令、`${secret:…}` 引用、「密钥」页列表都看不到；删服务器时连同 OAuth 与非 Active 行一起清掉。
use super::*;
use crate::security::principal::{
    stable_principal, PrincipalKind, StorageScopeKey, PRINCIPAL_HASH_VERSION_V2,
};
use std::path::Path;

const SERVER: &str = "srv-oauth-1";
const SERVER_NAME: &str = "remote-docs";

fn scope(root: &Path) -> AccountScopeSnapshot {
    let principal =
        stable_principal("issuer-mcp-oauth", "user-a", PrincipalKind::Enterprise).unwrap();
    let storage = StorageScopeKey::for_new_v2(&principal, "tenant-a").unwrap();
    AccountScopeSnapshot {
        auth_tenant_id: storage.auth_tenant_id.clone(),
        tenant_id: storage.auth_tenant_id,
        principal_key: storage.principal_key.clone(),
        storage_tenant_key: storage.storage_tenant_key,
        storage_user_key: storage.storage_user_key.clone(),
        hash_version: PRINCIPAL_HASH_VERSION_V2,
        user_id: "compat".to_owned(),
        user_hash: storage.storage_user_key,
        user_root: root.to_path_buf(),
    }
}

fn entry_of(scope: &AccountScopeSnapshot, slot: &str) -> String {
    CredentialLocator::for_scope(scope, CredentialKind::Mcp, SERVER, slot)
        .unwrap()
        .keyring_key()
        .unwrap()
}

#[test]
fn oauth_slots_have_their_own_namespace() {
    assert_eq!(normalize_key(OAUTH_KEY_TOKEN).unwrap(), "oauth.token");
    assert_eq!(normalize_key(OAUTH_KEY_CLIENT).unwrap(), "oauth.client");
    assert_eq!(key_of_slot("oauth.token"), OAUTH_KEY_TOKEN);
    // 环境变量写法永远落到大写 slot，不会撞上 `oauth.`。
    assert_eq!(normalize_key("oauth.token").unwrap(), "OAUTH_TOKEN");
    assert!(normalize_key("oauth:").is_err());
    assert!(normalize_key("oauth:Token").is_err());
    assert!(normalize_key("oauth:a.b").is_err());
    assert!(is_oauth_key("OAuth:token"));
    assert!(is_oauth_key("  oauth:token"));
    assert!(!is_oauth_key("header:authorization"));
    assert!(!is_oauth_key("OAUTH_TOKEN"));
    assert!(super::super::config::credentials::canonical_key(OAUTH_KEY_TOKEN).is_none());
}

#[test]
fn user_entry_points_reject_oauth_keys() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    let secrets = McpSecrets::new(&keyring, &scope).unwrap();
    for key in [OAUTH_KEY_TOKEN, "OAUTH:token", "oauth:client"] {
        assert!(secrets.set(SERVER, key, "x").is_err(), "{key}");
        assert!(secrets.delete(SERVER, key).is_err(), "{key}");
    }
    // 宿主入口只认 `oauth:`。
    assert!(secrets
        .set_oauth(SERVER, "header:authorization", "x")
        .is_err());
    assert!(secrets.set_oauth(SERVER, "API_KEY", "x").is_err());
}

#[test]
fn oauth_round_trip_is_hidden_from_set_keys_and_survives_sharding() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    let secrets = McpSecrets::new(&keyring, &scope).unwrap();
    // 超过 Windows 单条上限的值（Windows 上分片，其他平台单条）。
    let long = format!("{{\"access_token\":\"{}\"}}", "a".repeat(4000));
    secrets.set_oauth(SERVER, OAUTH_KEY_TOKEN, &long).unwrap();
    secrets
        .set_oauth(SERVER, OAUTH_KEY_CLIENT, "{\"client_id\":\"c\"}")
        .unwrap();
    secrets.set(SERVER, "header:x-api-key", "k").unwrap();

    assert_eq!(
        secrets
            .load_oauth(SERVER, OAUTH_KEY_TOKEN)
            .unwrap()
            .as_deref(),
        Some(long.as_str())
    );
    let keys = secrets.set_keys(SERVER).unwrap();
    assert_eq!(keys, HashSet::from(["header:x-api-key".to_owned()]));

    // 轮换：新值写入后旧值才被替换。
    secrets
        .set_oauth(SERVER, OAUTH_KEY_TOKEN, "{\"access_token\":\"b\"}")
        .unwrap();
    assert_eq!(
        secrets
            .load_oauth(SERVER, OAUTH_KEY_TOKEN)
            .unwrap()
            .as_deref(),
        Some("{\"access_token\":\"b\"}")
    );
    let too_big = "x".repeat(OAUTH_VALUE_MAX_BYTES + 1);
    assert!(secrets
        .set_oauth(SERVER, OAUTH_KEY_TOKEN, &too_big)
        .is_err());
}

#[test]
fn delete_all_clears_oauth_slots_non_active_rows_and_orphans() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    let secrets = McpSecrets::new(&keyring, &scope).unwrap();
    let long = "t".repeat(3000);
    secrets.set_oauth(SERVER, OAUTH_KEY_TOKEN, &long).unwrap();
    secrets.set(SERVER, "API_KEY", "v").unwrap();
    // 非 Active 行：旧实现按 set_keys 只删 Active，会漏。
    let stale = CredentialLocator::for_scope(&scope, CredentialKind::Mcp, SERVER, "STALE").unwrap();
    keyring.seed_raw(&stale.keyring_key().unwrap(), "old");
    secrets
        .registry
        .mark_needs_reauth(&stale, Some("CREDENTIAL_REAUTH_REQUIRED"))
        .unwrap();
    // 孤儿：钥匙串里有、注册表没登记的 OAuth 客户端条目。
    let client_entry = entry_of(&scope, "oauth.client");
    keyring.seed_raw(&client_entry, "{\"client_id\":\"c\"}");

    secrets.delete_all(SERVER).unwrap();

    for slot in ["oauth.token", "oauth.client", "API_KEY", "STALE"] {
        let entry = entry_of(&scope, slot);
        assert!(!keyring.has_raw_entry(&entry), "{slot}");
        // 分片（若有）也一并删掉。
        assert!(
            !keyring.has_raw_entry(&format!("{entry}#1.1")),
            "{slot} shard"
        );
    }
    assert!(secrets
        .load_oauth(SERVER, OAUTH_KEY_TOKEN)
        .unwrap()
        .is_none());
    assert!(secrets.stored_slots(SERVER).unwrap().is_empty());
}

#[test]
fn delete_oauth_only_touches_its_slot() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    let secrets = McpSecrets::new(&keyring, &scope).unwrap();
    secrets.set_oauth(SERVER, OAUTH_KEY_TOKEN, "tok").unwrap();
    secrets.set_oauth(SERVER, OAUTH_KEY_CLIENT, "cli").unwrap();
    secrets.delete_oauth(SERVER, OAUTH_KEY_TOKEN).unwrap();
    assert!(secrets
        .load_oauth(SERVER, OAUTH_KEY_TOKEN)
        .unwrap()
        .is_none());
    assert_eq!(
        secrets
            .load_oauth(SERVER, OAUTH_KEY_CLIENT)
            .unwrap()
            .as_deref(),
        Some("cli")
    );
}

#[test]
fn secret_references_cannot_read_oauth_state() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    let secrets = McpSecrets::new(&keyring, &scope).unwrap();
    secrets.set_oauth(SERVER, OAUTH_KEY_TOKEN, "tok").unwrap();
    secrets.set(SERVER, "API_KEY", "v").unwrap();
    for reference in [
        format!("mcp/{SERVER_NAME}/oauth:token"),
        format!("mcp/{SERVER_NAME}/OAUTH:token"),
    ] {
        assert_eq!(secrets.resolve(SERVER, SERVER_NAME, &reference), None);
    }
    assert_eq!(
        secrets
            .resolve(SERVER, SERVER_NAME, &format!("mcp/{SERVER_NAME}/API_KEY"))
            .as_deref(),
        Some("v")
    );
}
