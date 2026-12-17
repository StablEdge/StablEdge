//! 账号选择：按平台和主机挑账号，不跨主机。从 `tests.rs` 原样搬出（那个文件到了行数上限）。

use std::sync::Arc;

use super::accounts::select_account;
use super::codes;
use super::store::{AccountStore, MemorySecretStore};
use super::types::{ForgeAccountInfo, ForgePlatform};

#[test]
fn accounts_do_not_cross_hosts() {
    let server_base = "http://unused".to_string();
    let dir = tempfile::tempdir().unwrap();
    let mut store = AccountStore::new(
        dir.path(),
        "u".into(),
        Arc::new(MemorySecretStore::default()),
    );
    store.api_base_override = Some(server_base);
    let make = |platform, host: &str, login: &str| ForgeAccountInfo {
        key: super::accounts::account_key(platform, host, login),
        platform,
        host: host.into(),
        login: login.into(),
        scopes: None,
        missing_scopes: Vec::new(),
        allow_insecure_http: false,
        token_mask: String::new(),
        added_at: String::new(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    };
    let accounts = vec![
        make(ForgePlatform::Github, "github.com", "personal"),
        make(ForgePlatform::Github, "ghe.corp", "work"),
    ];
    let gh = Some(ForgePlatform::Github);
    assert_eq!(
        select_account(&accounts, gh, "ghe.corp", None)
            .unwrap()
            .login,
        "work"
    );
    assert_eq!(
        select_account(&accounts, gh, "ssh.github.com", None)
            .unwrap()
            .login,
        "personal"
    );
    let err = select_account(
        &accounts,
        gh,
        "ghe.corp",
        Some("github/github.com/personal"),
    )
    .unwrap_err();
    assert_eq!(err.code, codes::ACCOUNT_REQUIRED);
    let err =
        select_account(&accounts, Some(ForgePlatform::Gitlab), "github.com", None).unwrap_err();
    assert_eq!(err.code, codes::ACCOUNT_REQUIRED);
}
