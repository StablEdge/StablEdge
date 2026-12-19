//! 待删账本按存法分开：系统钥匙串和凭据文件各一本，两边条目名相同也互不读写、互不补删。
//!
//! 两个内存钥匙串分别代表「系统钥匙串」和「凭据文件」两种存放处，账本放在同一个配置目录下，
//! 文件名经 [`host_ledger_path`] 选，和宿主一样。会话的定位串只看租户和主体，所以两边的 K 相同。

use std::path::Path;

use super::{host_ledger_path, FILE_PENDING_DELETES_FILE_NAME, PENDING_DELETES_FILE_NAME};
use crate::security::error::{KeyringLockedReason, SecurityError};
use crate::security::keyring::session::session_locator;
use crate::security::keyring::{ApiKeyStore, AuthSession};
use crate::state::AccountScopeSnapshot;

const USER_KEY: &str = "0123456789abcdef";

fn scope(root: &Path) -> AccountScopeSnapshot {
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

fn session(token: &str) -> AuthSession {
    AuthSession {
        access_token: token.to_owned(),
        refresh_token: None,
        username: None,
        refresh_expires_at: None,
        must_change_password: false,
        saved_at: 1.0,
    }
}

fn locked() -> SecurityError {
    SecurityError::KeyringLocked(KeyringLockedReason::Locked)
}

/// 一台机器上的一种存放处：自己的条目（内存）、自己的用户目录、配置目录下自己的那本账。
struct Side {
    store: ApiKeyStore,
    scope: AccountScopeSnapshot,
}

impl Side {
    fn new(base: &Path, in_files: bool) -> Self {
        let config = base.join("config");
        let store = ApiKeyStore::in_memory()
            .with_pending_delete_ledger(host_ledger_path(&config, in_files));
        let root = base.join(if in_files {
            "files-user"
        } else {
            "keyring-user"
        });
        std::fs::create_dir_all(&root).unwrap();
        Self {
            store,
            scope: scope(&root),
        }
    }

    fn key(&self) -> String {
        session_locator(&self.scope).unwrap().keyring_key().unwrap()
    }

    /// 存一条会话，再在「删不掉」的情况下退出登录，账上就记下了 K。
    fn logged_out_while_unusable(&self, token: &str) {
        self.store
            .store_v2_auth_session(&self.scope, &session(token))
            .unwrap();
        self.store.set_memory_refusal(Some(locked));
        self.store
            .clear_session_with_policy(&self.scope, true)
            .unwrap();
        self.store.set_memory_refusal(None);
        assert!(self.store.is_delete_pending(&self.key()));
    }

    fn reopened_ledger_has(&self, base: &Path, in_files: bool) -> bool {
        Side::new(base, in_files)
            .store
            .is_delete_pending(&self.key())
    }
}

#[test]
fn the_two_ledgers_have_different_files_in_the_config_dir() {
    let config = Path::new("cfg");
    assert_eq!(
        host_ledger_path(config, false),
        config.join(PENDING_DELETES_FILE_NAME)
    );
    assert_eq!(
        host_ledger_path(config, true),
        config.join(FILE_PENDING_DELETES_FILE_NAME)
    );
    assert_ne!(PENDING_DELETES_FILE_NAME, FILE_PENDING_DELETES_FILE_NAME);
}

#[test]
fn keyring_ledger_survives_a_session_read_by_the_file_side() {
    let dir = tempfile::tempdir().unwrap();
    let keyring = Side::new(dir.path(), false);
    let files = Side::new(dir.path(), true);
    keyring.logged_out_while_unusable("gui");
    assert!(
        keyring.store.has_raw_entry(&keyring.key()),
        "still in the keyring"
    );
    // 文件那边同一账号有自己的会话：读会话会补删它自己的账，但不能碰钥匙串那本、也不能删自己的会话。
    files
        .store
        .store_v2_auth_session(&files.scope, &session("tui"))
        .unwrap();
    let loaded = files.store.load_v2_auth_session(&files.scope).unwrap();
    assert_eq!(loaded.expect("file session kept").access_token, "tui");
    assert!(
        keyring.reopened_ledger_has(dir.path(), false),
        "keyring ledger keeps K"
    );
    assert!(!files.reopened_ledger_has(dir.path(), true));
    assert!(keyring.store.has_raw_entry(&keyring.key()));
}

#[test]
fn file_ledger_survives_a_session_read_by_the_keyring_side() {
    let dir = tempfile::tempdir().unwrap();
    let keyring = Side::new(dir.path(), false);
    let files = Side::new(dir.path(), true);
    files.logged_out_while_unusable("tui");
    assert!(files.store.has_raw_entry(&files.key()), "still in the file");
    keyring
        .store
        .store_v2_auth_session(&keyring.scope, &session("gui"))
        .unwrap();
    let loaded = keyring.store.load_v2_auth_session(&keyring.scope).unwrap();
    assert_eq!(loaded.expect("keyring session kept").access_token, "gui");
    assert!(
        files.reopened_ledger_has(dir.path(), true),
        "file ledger keeps K"
    );
    assert!(!keyring.reopened_ledger_has(dir.path(), false));
    assert!(files.store.has_raw_entry(&files.key()));
}

#[test]
fn file_ledger_is_purged_only_by_the_file_side() {
    let dir = tempfile::tempdir().unwrap();
    let keyring = Side::new(dir.path(), false);
    let files = Side::new(dir.path(), true);
    files.logged_out_while_unusable("tui");
    keyring.store.purge_pending_deletes();
    assert!(
        files.reopened_ledger_has(dir.path(), true),
        "keyring side never purges it"
    );
    assert!(files.store.has_raw_entry(&files.key()));
    // 文件那边下次读会话时补删：条目删掉、账划掉、会话读不出来。
    assert!(files
        .store
        .load_v2_auth_session(&files.scope)
        .unwrap()
        .is_none());
    assert!(!files.store.has_raw_entry(&files.key()));
    assert!(!files.reopened_ledger_has(dir.path(), true));
    assert!(!files.store.has_pending_deletes());
}
