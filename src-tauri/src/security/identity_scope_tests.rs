//! 升级/换 ID 场景下的存储作用域解析回归。
//!
//! 背景：后端账号 ID 从整数 uid 换成 `user_uuid` 且 JWT 不再携带旧 ID，
//! 本地只能凭登录名把新身份接回旧数据根。这里覆盖"必须接回"与"绝不能接错"两侧。

use std::path::Path;

use tempfile::tempdir;

use super::auth::{user_id_to_hash, ScopeHints, SessionUsernameLookup};
use super::AuthManager;
use crate::state::paths::{CLAIMED_BY_ACCOUNT, TENANTS, USERS};
use crate::storage::db::{open_system_db, USER_DB_FILE};

const LEGACY_ID: &str = "412";
const LEGACY_TENANT: &str = "default";
const NEW_UUID: &str = "5a2f20360bc540f096c115ba79232c6f";
const COMPANY: &str = "2c51007af19e462d8bd9bf04f20eb55c";
const OTHER_COMPANY: &str = "647169fc6506415682975a54f2e2fb42";
const NO_KEYRING: SessionUsernameLookup<'static> = &|_, _| None;

fn user_root(config_dir: &Path, tenant: &str, user_id: &str) -> std::path::PathBuf {
    config_dir
        .join(TENANTS)
        .join(tenant)
        .join(USERS)
        .join(user_id_to_hash(user_id))
}

fn seed_legacy_root(config_dir: &Path, tenant: &str, user_id: &str) {
    let root = user_root(config_dir, tenant, user_id);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join(USER_DB_FILE), b"history").unwrap();
}

fn login_hints(username: &str) -> ScopeHints<'_> {
    ScopeHints {
        legacy_backend_user_id: None,
        username: Some(username),
        ..ScopeHints::default()
    }
}

/// 模拟旧版 keyring：只有旧作用域槽位里存着该登录名的会话。
fn keyring_with(
    tenant: &'static str,
    user_id: &'static str,
    username: &'static str,
) -> impl Fn(&str, &str) -> Option<String> {
    move |slot_tenant: &str, slot_hash: &str| {
        (slot_tenant == tenant && slot_hash == user_id_to_hash(user_id))
            .then(|| username.to_owned())
    }
}

#[test]
fn upgrade_adopts_legacy_root_when_keyring_session_carries_same_username() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    // 旧版本持久化过的身份：整数 uid + default 租户。
    auth.set_active_identity(LEGACY_ID, LEGACY_TENANT, ScopeHints::default(), NO_KEYRING)
        .unwrap();

    let keyring = keyring_with(LEGACY_TENANT, LEGACY_ID, "WuZeJian2");
    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), &keyring)
        .unwrap();

    assert_eq!(identity.backend_user_id, NEW_UUID);
    assert_eq!(identity.tenant_id, COMPANY);
    assert_eq!(identity.scope_user_id, LEGACY_ID);
    assert_eq!(identity.scope_tenant_id, LEGACY_TENANT);

    // 认领结果进别名表：之后没有任何线索也稳定落回同一目录。
    auth.clear_active_identity().unwrap();
    let again = auth
        .set_active_identity(NEW_UUID, COMPANY, ScopeHints::default(), NO_KEYRING)
        .unwrap();
    assert_eq!(again.scope_user_id, LEGACY_ID);
    assert_eq!(again.scope_tenant_id, LEGACY_TENANT);
}

#[test]
fn owner_record_survives_session_cleanup_and_still_adopts_legacy_root() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    // 升级后首启会话过期：keyring 被清空、身份被清掉，只剩清理前落下的归属记录。
    auth.record_scope_owner("wuzejian2", LEGACY_ID, LEGACY_TENANT)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("  WUZEJIAN2 "), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, LEGACY_ID);
    assert_eq!(identity.scope_tenant_id, LEGACY_TENANT);
}

#[test]
fn login_records_owner_for_the_resolved_scope() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), NO_KEYRING)
        .unwrap();

    let conn = open_system_db(dir.path()).unwrap();
    let row: (String, String, String) = conn
        .query_row(
            "SELECT username_lower, scope_user_id, scope_tenant_id FROM identity_scope_owner",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, ("wuzejian2".into(), NEW_UUID.into(), COMPANY.into()));
}

#[test]
fn claimed_marker_scan_recovers_root_without_previous_identity() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    std::fs::write(
        user_root(dir.path(), LEGACY_TENANT, LEGACY_ID).join(CLAIMED_BY_ACCOUNT),
        format!("claimed_at: x\nbackend_user_id: {LEGACY_ID}\nsource_hash: dev\n"),
    )
    .unwrap();

    let keyring = keyring_with(LEGACY_TENANT, LEGACY_ID, "wuzejian2");
    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), &keyring)
        .unwrap();
    assert_eq!(identity.scope_user_id, LEGACY_ID);
    assert_eq!(identity.scope_tenant_id, LEGACY_TENANT);
}

#[test]
fn different_username_never_adopts_someone_elses_root() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    auth.set_active_identity(LEGACY_ID, LEGACY_TENANT, ScopeHints::default(), NO_KEYRING)
        .unwrap();

    let keyring = keyring_with(LEGACY_TENANT, LEGACY_ID, "wuzejian2");
    let identity = auth
        .set_active_identity("other-uuid", COMPANY, login_hints("colleague"), &keyring)
        .unwrap();
    assert_eq!(identity.scope_user_id, "other-uuid");
    assert_eq!(identity.scope_tenant_id, COMPANY);
}

#[test]
fn empty_username_falls_back_to_fresh_scope() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    auth.record_scope_owner("", LEGACY_ID, LEGACY_TENANT)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("   "), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    let conn = open_system_db(dir.path()).unwrap();
    let owners: i64 = conn
        .query_row("SELECT COUNT(*) FROM identity_scope_owner", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(owners, 0, "blank usernames must not create owner rows");
}

#[test]
fn ambiguous_legacy_roots_are_not_guessed() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    seed_legacy_root(dir.path(), COMPANY, "777");
    auth.record_scope_owner("wuzejian2", LEGACY_ID, LEGACY_TENANT)
        .unwrap();
    auth.record_scope_owner("wuzejian2", "777", COMPANY)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
}

#[test]
fn root_already_linked_to_another_account_is_refused() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), LEGACY_TENANT, LEGACY_ID);
    // 另一个后端账号已经把旧目录认领走了。
    auth.set_active_identity(
        "other-uuid",
        COMPANY,
        ScopeHints {
            legacy_backend_user_id: Some(LEGACY_ID),
            username: None,
            ..ScopeHints::default()
        },
        NO_KEYRING,
    )
    .unwrap();
    auth.clear_active_identity().unwrap();
    auth.record_scope_owner("wuzejian2", LEGACY_ID, LEGACY_TENANT)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
}

fn seed_claimed_root(config_dir: &Path, tenant: &str, user_id: &str) {
    seed_legacy_root(config_dir, tenant, user_id);
    std::fs::write(
        user_root(config_dir, tenant, user_id).join(CLAIMED_BY_ACCOUNT),
        format!("claimed_at: x\nbackend_user_id: {user_id}\nsource_hash: dev\n"),
    )
    .unwrap();
}

fn read_alias(
    config_dir: &Path,
    backend_user_id: &str,
    tenant_id: &str,
) -> Option<(String, String)> {
    let conn = open_system_db(config_dir).unwrap();
    conn.query_row(
        "SELECT scope_user_id, scope_tenant_id FROM identity_scope_alias \
         WHERE backend_user_id = ?1 AND tenant_id = ?2",
        rusqlite::params![backend_user_id, tenant_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .ok()
}

/// 现场复现（jmm）：同一 UUID 在 `default`、A 企业、B 企业各有一份历史；只有 `default`
/// 槽位的 keyring 会话还带着登录名。登录 A 企业必须落回 A 企业自己的目录，而不是被
/// "唯一候选"送进 `default` 目录——那正是用户看到的"历史全部丢失"。
#[test]
fn existing_root_of_the_same_account_and_tenant_wins_over_username_claim() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_claimed_root(dir.path(), LEGACY_TENANT, NEW_UUID);
    seed_claimed_root(dir.path(), COMPANY, NEW_UUID);
    seed_claimed_root(dir.path(), OTHER_COMPANY, NEW_UUID);

    let keyring = keyring_with(LEGACY_TENANT, NEW_UUID, "jmm");
    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("jmm"), &keyring)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
    assert_eq!(
        read_alias(dir.path(), NEW_UUID, COMPANY),
        Some((NEW_UUID.into(), COMPANY.into()))
    );
}

/// 切换企业时，上一次身份是同一账号但另一个租户：不得沿用上一租户的目录。
#[test]
fn switching_company_never_reuses_the_previous_company_root() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_claimed_root(dir.path(), COMPANY, NEW_UUID);
    auth.set_active_identity(NEW_UUID, COMPANY, login_hints("jmm"), NO_KEYRING)
        .unwrap();

    let switched = auth
        .set_active_identity(NEW_UUID, OTHER_COMPANY, login_hints("jmm"), NO_KEYRING)
        .unwrap();
    assert_eq!(switched.scope_user_id, NEW_UUID);
    assert_eq!(switched.scope_tenant_id, OTHER_COMPANY);

    // 切回来仍然是 A 企业自己的目录。
    let back = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("jmm"), NO_KEYRING)
        .unwrap();
    assert_eq!(back.scope_tenant_id, COMPANY);
}

/// 登录名认领不允许跨租户接同一账号 ID 的目录：`default` 下的个人历史不属于企业租户。
#[test]
fn username_claim_never_adopts_the_same_id_under_another_tenant() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_claimed_root(dir.path(), LEGACY_TENANT, NEW_UUID);
    auth.record_scope_owner("jmm", NEW_UUID, LEGACY_TENANT)
        .unwrap();

    let keyring = keyring_with(LEGACY_TENANT, NEW_UUID, "jmm");
    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("jmm"), &keyring)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
}

/// 旧 ID 目录只允许从当前租户或 `default` 接回；另一个企业下的旧 ID 目录不是候选。
#[test]
fn username_claim_ignores_legacy_roots_from_unrelated_tenants() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_legacy_root(dir.path(), OTHER_COMPANY, LEGACY_ID);
    auth.record_scope_owner("wuzejian2", LEGACY_ID, OTHER_COMPANY)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
}

/// 0.4.0 首版已经落库的跨租户同 ID 别名在下次登录时被丢弃并重写为本租户目录。
#[test]
fn cross_tenant_same_id_alias_from_previous_build_is_repaired_on_login() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    seed_claimed_root(dir.path(), LEGACY_TENANT, NEW_UUID);
    seed_claimed_root(dir.path(), COMPANY, NEW_UUID);
    {
        let conn = open_system_db(dir.path()).unwrap();
        conn.execute(
            "INSERT INTO identity_scope_alias VALUES (?1, ?2, ?1, ?3, 'x')",
            rusqlite::params![NEW_UUID, COMPANY, LEGACY_TENANT],
        )
        .unwrap();
    }

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("jmm"), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
    assert_eq!(identity.scope_tenant_id, COMPANY);
    assert_eq!(
        read_alias(dir.path(), NEW_UUID, COMPANY),
        Some((NEW_UUID.into(), COMPANY.into()))
    );
}

#[test]
fn owner_candidate_without_database_on_disk_is_ignored() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.record_scope_owner("wuzejian2", LEGACY_ID, LEGACY_TENANT)
        .unwrap();

    let identity = auth
        .set_active_identity(NEW_UUID, COMPANY, login_hints("wuzejian2"), NO_KEYRING)
        .unwrap();
    assert_eq!(identity.scope_user_id, NEW_UUID);
}
