use super::*;
use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
use crate::security::credential_registry::CredentialRegistration;
use std::path::Path;

const PROVIDER: ConnectorProvider = ConnectorProvider::Wechat;
const ACCOUNT: &str = "bot-1";
const LEGACY_VALUE: &str = "legacy-test-credential";
const OWN_USER_KEY: &str = "0123456789abcdef";
const OTHER_USER_KEY: &str = "fedcba9876543210";
const PRINCIPAL: &str = "p2_00000000000000000000000000000001";

fn scope(root: &Path, tenant: &str, user_key: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: tenant.to_owned(),
        tenant_id: tenant.to_owned(),
        principal_key: PRINCIPAL.to_owned(),
        storage_tenant_key: tenant.to_owned(),
        storage_user_key: user_key.to_owned(),
        hash_version: crate::security::principal::PRINCIPAL_HASH_VERSION_V1,
        user_id: "compat".to_owned(),
        user_hash: user_key.to_owned(),
        user_root: root.to_path_buf(),
    }
}

fn account(provider: ConnectorProvider, account_id: &str) -> ConnectorAccountConfig {
    ConnectorAccountConfig {
        provider,
        account_id: account_id.to_owned(),
        enabled: true,
        permission: Default::default(),
        allow_send_files: false,
        peer_approval: Default::default(),
        outbound_peer_allowlist: Vec::new(),
        model_key: None,
        proxy_url: None,
    }
}

fn config_with(accounts: Vec<ConnectorAccountConfig>) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts,
    }
}

fn locator(scope: &AccountScopeSnapshot) -> CredentialLocator {
    CredentialLocator::for_scope(scope, CredentialKind::Channel, PROVIDER.slug(), ACCOUNT).unwrap()
}

fn v2_key(scope: &AccountScopeSnapshot) -> String {
    locator(scope).keyring_key().unwrap()
}

fn legacy_key(user_key: &str) -> String {
    ApiKeyStore::legacy_channel_secret_key(user_key, PROVIDER.slug(), ACCOUNT)
}

fn row(scope: &AccountScopeSnapshot) -> Option<CredentialRegistration> {
    CredentialRegistry::for_scope(scope)
        .unwrap()
        .find(&locator(scope))
        .unwrap()
}

fn load(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    config: &ChannelConfig,
) -> Option<String> {
    keyring
        .load_scoped_channel_secret(scope, config, PROVIDER.slug(), ACCOUNT)
        .unwrap()
}

#[test]
fn channel_secret_keys_are_scoped_per_user_provider_and_account() {
    let a = ApiKeyStore::legacy_channel_secret_key("hash-a", "telegram", "bot");
    // 换用户 / 换 provider / 换账号都必须落到不同槽位，否则会互相覆盖。
    assert_ne!(
        a,
        ApiKeyStore::legacy_channel_secret_key("hash-b", "telegram", "bot")
    );
    assert_ne!(
        a,
        ApiKeyStore::legacy_channel_secret_key("hash-a", "webhook", "bot")
    );
    assert_ne!(
        a,
        ApiKeyStore::legacy_channel_secret_key("hash-a", "telegram", "bot-2")
    );
    // 前缀必须保持 `<tenant>:<hash>:`，"重置应用"按这个前缀批量清理。
    assert!(a.starts_with(&format!("{DEFAULT_TENANT_ID}:hash-a:")));
    assert_eq!(a, "default:hash-a:channel:telegram:bot");
}

#[test]
fn legacy_key_owner_only_parses_the_exact_channel_layout() {
    let key = legacy_key(OWN_USER_KEY);
    assert_eq!(
        legacy_key_owner(&key, PROVIDER.slug(), ACCOUNT),
        Some(OWN_USER_KEY)
    );
    assert_eq!(legacy_key_owner(&key, "telegram", ACCOUNT), None);
    assert_eq!(legacy_key_owner(&key, PROVIDER.slug(), "bot-2"), None);
    // 用户段里混入分隔符时无法唯一切分，一律拒绝。
    let ambiguous = legacy_key("user:extra");
    assert_eq!(legacy_key_owner(&ambiguous, PROVIDER.slug(), ACCOUNT), None);
}

#[test]
fn enterprise_identity_migrates_own_legacy_key_for_registered_account() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OWN_USER_KEY), LEGACY_VALUE);
    // 复现故障态：此前读不到旧键，账号已被标成 needs_reauth。
    CredentialRegistry::for_scope(&scope)
        .unwrap()
        .mark_needs_reauth(&locator(&scope), Some("CREDENTIAL_REAUTH_REQUIRED"))
        .unwrap();
    let config = config_with(vec![account(PROVIDER, ACCOUNT)]);

    assert_eq!(
        load(&keyring, &scope, &config).as_deref(),
        Some(LEGACY_VALUE)
    );

    assert!(keyring.has_raw_entry(&v2_key(&scope)));
    let migrated = row(&scope).expect("registry row after migration");
    assert_eq!(migrated.state, CredentialState::DeletePending);
    assert_ne!(migrated.state, CredentialState::NeedsReauth);
    assert_eq!(
        migrated.legacy_key.as_deref(),
        Some(legacy_key(OWN_USER_KEY).as_str())
    );
    assert_eq!(
        migrated.delete_after_version.as_deref(),
        Some(LEGACY_KEY_GC_MIN_VERSION)
    );
    // 旧键留给 GC 回收；第二次读直接命中 v2，状态不回退。
    assert!(keyring.has_raw_entry(&legacy_key(OWN_USER_KEY)));
    assert_eq!(
        load(&keyring, &scope, &config).as_deref(),
        Some(LEGACY_VALUE)
    );
    assert_eq!(row(&scope).unwrap().state, CredentialState::DeletePending);
}

#[test]
fn local_identity_still_falls_back_without_config_registration() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), LOCAL_AUTH_TENANT_ID, OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OWN_USER_KEY), LEGACY_VALUE);

    let empty = ChannelConfig::default();
    assert_eq!(
        load(&keyring, &scope, &empty).as_deref(),
        Some(LEGACY_VALUE)
    );
    assert!(keyring.has_raw_entry(&v2_key(&scope)));
    assert_eq!(row(&scope).unwrap().state, CredentialState::DeletePending);
}

#[test]
fn enterprise_identity_never_reads_another_users_legacy_key() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OTHER_USER_KEY), LEGACY_VALUE);
    let config = config_with(vec![account(PROVIDER, ACCOUNT)]);

    assert_eq!(load(&keyring, &scope, &config), None);
    assert!(!keyring.has_raw_entry(&v2_key(&scope)));
    assert!(keyring.has_raw_entry(&legacy_key(OTHER_USER_KEY)));
    // 只会尝试本人的旧键（不存在），别人的键既不读也不登记。
    assert!(row(&scope).is_none());
    // 本机账号同样只认自己的用户段。
    let local = self::scope(dir.path(), LOCAL_AUTH_TENANT_ID, OWN_USER_KEY);
    assert_eq!(load(&keyring, &local, &ChannelConfig::default()), None);
    assert!(!keyring.has_raw_entry(&v2_key(&local)));
}

#[test]
fn enterprise_identity_never_migrates_accounts_outside_current_tenant_config() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-b", OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OWN_USER_KEY), LEGACY_VALUE);
    // 当前公司的配置里没有这个账号（只有别的 provider / 别的账号）。
    let config = config_with(vec![
        account(ConnectorProvider::Telegram, ACCOUNT),
        account(PROVIDER, "bot-2"),
    ]);

    assert_eq!(load(&keyring, &scope, &config), None);
    assert!(!keyring.has_raw_entry(&v2_key(&scope)));
    assert!(keyring.has_raw_entry(&legacy_key(OWN_USER_KEY)));
    assert_eq!(row(&scope).unwrap().state, CredentialState::NeedsReauth);

    // 删除也只动本作用域：未登记的账号不会顺带删掉旧键。
    keyring
        .delete_scoped_channel_secret(&scope, &config, PROVIDER.slug(), ACCOUNT)
        .unwrap();
    assert!(keyring.has_raw_entry(&legacy_key(OWN_USER_KEY)));
}

#[test]
fn enterprise_delete_removes_legacy_key_so_it_cannot_resurrect() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OWN_USER_KEY), LEGACY_VALUE);
    let config = config_with(vec![account(PROVIDER, ACCOUNT)]);
    assert!(load(&keyring, &scope, &config).is_some());

    keyring
        .delete_scoped_channel_secret(&scope, &config, PROVIDER.slug(), ACCOUNT)
        .unwrap();
    assert!(!keyring.has_raw_entry(&v2_key(&scope)));
    assert!(!keyring.has_raw_entry(&legacy_key(OWN_USER_KEY)));
    assert_eq!(load(&keyring, &scope, &config), None);
}

#[test]
fn enterprise_rewrite_after_migration_keeps_legacy_key_registered_for_gc() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", OWN_USER_KEY);
    let keyring = ApiKeyStore::in_memory();
    keyring.seed_raw(&legacy_key(OWN_USER_KEY), LEGACY_VALUE);
    let config = config_with(vec![account(PROVIDER, ACCOUNT)]);
    assert!(load(&keyring, &scope, &config).is_some());

    keyring
        .store_scoped_channel_secret(&scope, PROVIDER.slug(), ACCOUNT, "rotated-test-credential")
        .unwrap();
    let rewritten = row(&scope).unwrap();
    assert_eq!(rewritten.state, CredentialState::DeletePending);
    assert_eq!(
        rewritten.legacy_key.as_deref(),
        Some(legacy_key(OWN_USER_KEY).as_str())
    );
    assert_eq!(
        load(&keyring, &scope, &config).as_deref(),
        Some("rotated-test-credential")
    );
}

const FAKE_SECRET: &str = "sk-fake-feishu-secret-123";

#[derive(Clone, Default)]
struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("capture").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn captured<T>(f: impl FnOnce() -> T) -> (T, String) {
    let capture = Capture::default();
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .finish();
    let value = tracing::subscriber::with_default(subscriber, f);
    let bytes = capture.0.lock().expect("capture").clone();
    (value, String::from_utf8(bytes).expect("utf8 log"))
}

/// 两条失败路径都在写 keyring 之前返回（非法作用域 / 账号段带分隔符）。
/// `channel_secret_set` 失败时用 `%error` 记日志，所以 `Display` 也不能带凭据。
#[test]
fn failed_store_keeps_secret_out_of_error_and_logs() {
    let dir = tempfile::tempdir().unwrap();
    let keyring = ApiKeyStore::in_memory();
    let cases = [
        (AccountScopeSnapshot::default(), "bot"),
        (scope(dir.path(), "tenant", OWN_USER_KEY), "bad:account"),
    ];
    for (scope, account_id) in cases {
        let (result, logs) = captured(|| {
            keyring.store_scoped_channel_secret(
                &scope,
                ConnectorProvider::Lark.slug(),
                account_id,
                FAKE_SECRET,
            )
        });
        let error = result.expect_err("非法作用域或账号必须拒绝");
        for rendered in [format!("{error:?}"), error.to_string()] {
            assert!(!rendered.contains(FAKE_SECRET), "错误回显凭据：{rendered}");
        }
        assert!(!logs.contains(FAKE_SECRET), "日志回显凭据：{logs}");
    }
}
