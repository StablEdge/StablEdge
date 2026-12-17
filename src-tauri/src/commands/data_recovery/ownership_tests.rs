//! 数据找回归属（0.4.5 P0）：唯一判定函数 + inspect / approve / apply 共用的宿主侧强制校验。
//!
//! inspect 走 `resolve_owned_source`，approve / apply 走 `require_owned_session_source`；
//! 命令本身需要 Tauri `State`，这里直接测它们调用的校验函数。

use super::codes;
use super::ownership::{is_current_account_source, CurrentAccount};
use super::scan::CandidateRoot;
use super::scan_tests::{
    alias, claim, signed_in, OTHER_BACKEND_ID, OTHER_TENANT_ID, OWN_BACKEND_ID,
};
use super::source::{require_owned_session_source, resolve_owned_source};
use super::tests::{fixture, Fixture};
use crate::security::auth::user_id_to_hash;
use crate::state::paths::{tenant_user_root, CONVERSATIONS, DEFAULT_TENANT_ID};
use crate::state::{AccountScopeSnapshot, LOCAL_AUTH_TENANT_ID};
use std::path::{Path, PathBuf};

/// 已登录账号所在的认证租户（任意非本机值）。
const SIGNED_IN_AUTH_TENANT: &str = "tenant-auth";
/// 本机账号的设备 ID。
const DEVICE_USER_ID: &str = "device-1";

fn inspect(fx: &Fixture, root: &Path, current: &CurrentAccount) -> Result<PathBuf, String> {
    resolve_owned_source(
        &fx.config_dir,
        &fx.current_root,
        &root.to_string_lossy(),
        current,
    )
    .map_err(|error| error.code)
}

fn apply(fx: &Fixture, root: &Path, current: &CurrentAccount) -> Result<(), String> {
    require_owned_session_source(&fx.config_dir, &fx.current_root, root, current)
        .map_err(|error| error.code)
}

fn not_owned<T>() -> Result<T, String> {
    Err(codes::SOURCE_NOT_OWNED.into())
}

fn candidate(tenant_id: &str, legacy_flat: bool) -> CandidateRoot {
    CandidateRoot {
        root: PathBuf::from("unused"),
        tenant_id: tenant_id.into(),
        user_hash: user_id_to_hash("scope"),
        legacy_flat,
    }
}

#[test]
fn ownership_requires_same_tenant_and_same_backend_user_id() {
    let me = signed_in(OWN_BACKEND_ID);
    let own = Some(OWN_BACKEND_ID);
    let same_tenant = candidate(DEFAULT_TENANT_ID, false);
    assert!(is_current_account_source(&me, &same_tenant, own));
    let other_user = Some(OTHER_BACKEND_ID);
    assert!(!is_current_account_source(&me, &same_tenant, other_user));
    assert!(!is_current_account_source(&me, &same_tenant, None));
    assert!(!is_current_account_source(&me, &same_tenant, Some("  ")));
    let other_tenant = candidate(OTHER_TENANT_ID, false);
    assert!(!is_current_account_source(&me, &other_tenant, own));
    let legacy_flat = candidate(DEFAULT_TENANT_ID, true);
    assert!(!is_current_account_source(&me, &legacy_flat, own));
    let anonymous = CurrentAccount::default();
    assert!(!is_current_account_source(&anonymous, &same_tenant, own));
    let blank = CurrentAccount {
        tenant_id: String::new(),
        backend_user_id: Some(OWN_BACKEND_ID.into()),
    };
    let untenanted = candidate("", false);
    assert!(!is_current_account_source(&blank, &untenanted, own));
}

#[test]
fn current_account_from_snapshot_treats_local_account_as_signed_out() {
    let local = AccountScopeSnapshot {
        auth_tenant_id: LOCAL_AUTH_TENANT_ID.into(),
        storage_tenant_key: DEFAULT_TENANT_ID.into(),
        user_id: DEVICE_USER_ID.into(),
        ..AccountScopeSnapshot::default()
    };
    let current = CurrentAccount::from_snapshot(&local);
    assert_eq!(current.tenant_id, DEFAULT_TENANT_ID);
    assert_eq!(current.backend_user_id, None);

    let signed_in = AccountScopeSnapshot {
        auth_tenant_id: SIGNED_IN_AUTH_TENANT.into(),
        storage_tenant_key: OTHER_TENANT_ID.into(),
        user_id: OWN_BACKEND_ID.into(),
        ..AccountScopeSnapshot::default()
    };
    let current = CurrentAccount::from_snapshot(&signed_in);
    assert_eq!(current.tenant_id, OTHER_TENANT_ID);
    assert_eq!(current.backend_user_id.as_deref(), Some(OWN_BACKEND_ID));
}

#[test]
fn inspect_and_apply_accept_own_source() {
    let fx = fixture();
    claim(&fx.source_root, OWN_BACKEND_ID);
    let me = signed_in(OWN_BACKEND_ID);
    let expected = Ok(fx.source_root.clone());
    assert_eq!(inspect(&fx, &fx.source_root, &me), expected);
    assert_eq!(apply(&fx, &fx.source_root, &me), Ok(()));

    // `identity_scope_alias` 标签同样可以证明归属。
    let scope_hash = user_id_to_hash("scope-own");
    let aliased = tenant_user_root(&fx.config_dir, DEFAULT_TENANT_ID, &scope_hash);
    std::fs::create_dir_all(aliased.join(CONVERSATIONS)).unwrap();
    alias(&fx.config_dir, "scope-own", OWN_BACKEND_ID);
    assert_eq!(inspect(&fx, &aliased, &me), Ok(aliased.clone()));
    assert_eq!(apply(&fx, &aliased, &me), Ok(()));
}

#[test]
fn inspect_and_apply_reject_other_users_source_in_same_tenant() {
    let fx = fixture();
    claim(&fx.source_root, OTHER_BACKEND_ID);
    let me = signed_in(OWN_BACKEND_ID);
    assert_eq!(inspect(&fx, &fx.source_root, &me), not_owned());
    assert_eq!(apply(&fx, &fx.source_root, &me), not_owned());
}

#[test]
fn inspect_and_apply_reject_other_tenants_source() {
    let fx = fixture();
    let other_tenant = tenant_user_root(&fx.config_dir, OTHER_TENANT_ID, "eeeeeeeeeeeeeeee");
    claim(&other_tenant, OWN_BACKEND_ID);
    std::fs::create_dir_all(other_tenant.join(CONVERSATIONS)).unwrap();
    let me = signed_in(OWN_BACKEND_ID);
    assert_eq!(inspect(&fx, &other_tenant, &me), not_owned());
    assert_eq!(apply(&fx, &other_tenant, &me), not_owned());
}

#[test]
fn inspect_and_apply_reject_unattributed_sources() {
    let fx = fixture();
    let me = signed_in(OWN_BACKEND_ID);
    // 没有后端账号 ID 标签的设备目录。
    assert_eq!(inspect(&fx, &fx.source_root, &me), not_owned());
    assert_eq!(apply(&fx, &fx.source_root, &me), not_owned());
    // v0 扁平目录：即使带着当前后端 ID 的标签也不认。
    let legacy = fx.config_dir.join("cccccccccccccccc");
    claim(&legacy, OWN_BACKEND_ID);
    std::fs::create_dir_all(legacy.join(CONVERSATIONS)).unwrap();
    assert_eq!(inspect(&fx, &legacy, &me), not_owned());
    assert_eq!(apply(&fx, &legacy, &me), not_owned());
    // 未登录：没有后端账号 ID，什么都不是本人的。
    claim(&fx.source_root, OWN_BACKEND_ID);
    let anonymous = CurrentAccount::default();
    assert_eq!(inspect(&fx, &fx.source_root, &anonymous), not_owned());
    assert_eq!(apply(&fx, &fx.source_root, &anonymous), not_owned());
}

#[test]
fn non_candidate_paths_are_still_rejected_before_ownership() {
    let fx = fixture();
    let me = signed_in(OWN_BACKEND_ID);
    let rejected = Err(codes::SOURCE_REJECTED.into());
    assert_eq!(inspect(&fx, &fx.current_root, &me), rejected);
    let rejected = Err(codes::SOURCE_REJECTED.into());
    assert_eq!(apply(&fx, Path::new("C:/Windows"), &me), rejected);
}
