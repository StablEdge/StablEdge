use super::*;
use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};

#[test]
fn disabled_accounts_are_never_offered_to_the_connector() {
    // 账号被停用后即便 keyring 里还留着凭据，也不该再进启动帧。
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![
            ConnectorAccountConfig {
                provider: ConnectorProvider::Telegram,
                account_id: "live".to_owned(),
                enabled: true,
                permission: Default::default(),
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["peer".into()],
                model_key: None,
                proxy_url: None,
            },
            ConnectorAccountConfig {
                provider: ConnectorProvider::Telegram,
                account_id: "paused".to_owned(),
                enabled: false,
                permission: Default::default(),
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["peer".into()],
                model_key: None,
                proxy_url: None,
            },
        ],
    };
    let eligible = eligible_accounts(&config);
    assert_eq!(eligible.len(), 1);
    assert_eq!(eligible[0].account_id, "live");
}

const USER_KEY: &str = "0123456789abcdef";
const OTHER_USER_KEY: &str = "fedcba9876543210";
const LEGACY_VALUE: &str = "legacy-test-credential";

fn enterprise_scope(root: &std::path::Path) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".to_owned(),
        tenant_id: "tenant-a".to_owned(),
        principal_key: "p2_00000000000000000000000000000001".to_owned(),
        storage_tenant_key: "tenant-a".to_owned(),
        storage_user_key: USER_KEY.to_owned(),
        hash_version: crate::security::principal::PRINCIPAL_HASH_VERSION_V1,
        user_id: "compat".to_owned(),
        user_hash: USER_KEY.to_owned(),
        user_root: root.to_path_buf(),
    }
}

fn wechat_config(account_id: &str) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Wechat,
            account_id: account_id.to_owned(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: Vec::new(),
            model_key: None,
            proxy_url: None,
        }],
    }
}

/// 旧版（local 时代）渠道凭据键：`default:<storage_user_key>:channel:<provider>:<account>`。
fn legacy_key(user_key: &str, account_id: &str) -> String {
    format!(
        "default:{user_key}:channel:{}:{account_id}",
        ConnectorProvider::Wechat.slug()
    )
}

fn mark_needs_reauth(scope: &AccountScopeSnapshot, account_id: &str) {
    use crate::security::credential_registry::{
        CredentialKind, CredentialLocator, CredentialRegistry,
    };
    let locator = CredentialLocator::for_scope(
        scope,
        CredentialKind::Channel,
        ConnectorProvider::Wechat.slug(),
        account_id,
    )
    .unwrap();
    CredentialRegistry::for_scope(scope)
        .unwrap()
        .mark_needs_reauth(&locator, Some("CREDENTIAL_REAUTH_REQUIRED"))
        .unwrap();
}

fn skipped_codes(selection: &StartSelection<'_>) -> Vec<(String, &'static str)> {
    selection
        .skipped
        .iter()
        .map(|(_, account_id, reason)| (account_id.clone(), reason.code()))
        .collect()
}

/// 凭据只在 local 旧键、当前是企业身份，且登记表已被此前的故障标成 needs_reauth：
/// 回退读取能救回来，账号要进启动帧，account_skip 里不能有它。
#[test]
fn legacy_fallback_success_is_not_recorded_as_skipped() {
    let dir = tempfile::tempdir().unwrap();
    let scope = enterprise_scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(USER_KEY, "bot-1"), LEGACY_VALUE);
    mark_needs_reauth(&scope, "bot-1");
    let config = wechat_config("bot-1");

    let selection = accounts_with_credentials(&keyring, &scope, &config);
    assert_eq!(selection.ready.len(), 1);
    assert_eq!(selection.ready[0].1, LEGACY_VALUE);
    assert!(selection.skipped.is_empty());
}

/// 回退之后仍读不到：登记表没判要重新授权时记「缺少凭据」，判了才记「要重新授权」。
#[test]
fn unrecoverable_accounts_are_classified_after_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let scope = enterprise_scope(dir.path());
    let keyring = ApiKeyStore::in_memory();
    // 只有别人的旧键：不允许回退，等同于没有凭据。
    keyring.seed_raw(&legacy_key(OTHER_USER_KEY, "bot-1"), LEGACY_VALUE);
    let config = wechat_config("bot-1");

    let selection = accounts_with_credentials(&keyring, &scope, &config);
    assert!(selection.ready.is_empty());
    assert_eq!(
        skipped_codes(&selection),
        vec![("bot-1".to_owned(), "CHANNEL_ACCOUNT_CREDENTIAL_MISSING")]
    );

    mark_needs_reauth(&scope, "bot-1");
    let selection = accounts_with_credentials(&keyring, &scope, &config);
    assert!(selection.ready.is_empty());
    assert_eq!(
        skipped_codes(&selection),
        vec![("bot-1".to_owned(), "CHANNEL_ACCOUNT_NEEDS_REAUTH")]
    );
}

/// 端到端：企业身份下只剩旧版渠道凭据键时，启动帧仍要带上该账号（不能判成缺少凭据）。
#[test]
fn enterprise_account_with_only_legacy_credential_is_startable() {
    let dir = tempfile::tempdir().unwrap();
    let user_key = "0123456789abcdef";
    let scope = AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".to_owned(),
        tenant_id: "tenant-a".to_owned(),
        principal_key: "p2_00000000000000000000000000000001".to_owned(),
        storage_tenant_key: "tenant-a".to_owned(),
        storage_user_key: user_key.to_owned(),
        hash_version: crate::security::principal::PRINCIPAL_HASH_VERSION_V1,
        user_id: "compat".to_owned(),
        user_hash: user_key.to_owned(),
        user_root: dir.path().to_path_buf(),
    };
    let keyring = ApiKeyStore::in_memory();
    let provider = ConnectorProvider::Wechat;
    keyring.seed_raw(
        &format!("default:{user_key}:channel:{}:bot-1", provider.slug()),
        "legacy-test-credential",
    );
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider,
            account_id: "bot-1".to_owned(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: Vec::new(),
            model_key: None,
            proxy_url: None,
        }],
    };

    for _ in 0..2 {
        // 第一次走旧键迁移，第二次直接命中 v2；两次都必须可启动。
        let selection = accounts_with_credentials(&keyring, &scope, &config);
        assert!(selection.skipped.is_empty());
        let ready = selection.ready;
        assert_eq!(ready.len(), 1);
        assert_eq!(ready[0].0.account_id, "bot-1");
        assert_eq!(ready[0].1, "legacy-test-credential");
    }
}
