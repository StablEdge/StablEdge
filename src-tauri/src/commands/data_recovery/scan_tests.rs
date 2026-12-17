//! 数据找回：候选目录枚举、扫描只返回本人目录（0.4.5 P0）与来源路径校验。

use super::ownership::CurrentAccount;
use super::scan::{candidate_roots, scan_sources};
use super::source::resolve_source;
use super::tests::{fixture, write, CURRENT_HASH, SOURCE_HASH};
use crate::security::auth::user_id_to_hash;
use crate::security::identity_scope::record_scope_owner;
use crate::state::paths::{
    tenant_user_root, CLAIMED_BY_ACCOUNT, CONVERSATIONS, DEFAULT_TENANT_ID, SKILLS, TASKS,
};
use crate::storage::db::open_system_db;
use std::path::Path;

/// 当前登录账号的后端账号 ID。
pub(super) const OWN_BACKEND_ID: &str = "backend-42";
/// 同机另一个账号的后端账号 ID。
pub(super) const OTHER_BACKEND_ID: &str = "backend-77";
/// 另一家企业的租户目录名。
pub(super) const OTHER_TENANT_ID: &str = "corp";

pub(super) fn signed_in(backend_user_id: &str) -> CurrentAccount {
    CurrentAccount {
        tenant_id: DEFAULT_TENANT_ID.into(),
        backend_user_id: Some(backend_user_id.into()),
    }
}

/// 写 `.claimed_by_account`，给目录贴上后端账号 ID 标签。
pub(super) fn claim(root: &Path, backend_user_id: &str) {
    write(
        &root.join(CLAIMED_BY_ACCOUNT),
        &format!("claimed_at: x\nbackend_user_id: {backend_user_id}\nsource_hash: y\n"),
    );
}

/// 在 `identity_scope_alias` 里登记默认租户下 `scope_user_id → backend_user_id`。
pub(super) fn alias(config_dir: &Path, scope_user_id: &str, backend_id: &str) {
    let conn = open_system_db(config_dir).unwrap();
    conn.execute(
        "INSERT INTO identity_scope_alias \
         (backend_user_id, tenant_id, scope_user_id, scope_tenant_id, linked_at) \
         VALUES (?1, ?2, ?3, ?2, 'x')",
        rusqlite::params![backend_id, DEFAULT_TENANT_ID, scope_user_id],
    )
    .unwrap();
}

#[test]
fn scan_lists_only_own_scopes_with_counts() {
    let fx = fixture();
    let roots = candidate_roots(&fx.config_dir, &fx.current_root);
    assert_eq!(roots.len(), 1);
    assert_eq!(roots[0].root, fx.source_root);
    assert_eq!(roots[0].user_hash, SOURCE_HASH);
    assert!(!roots[0].legacy_flat);

    // 没有任何归属标签时 fail-closed：一个都不返回。
    let unlabelled =
        scan_sources(&fx.config_dir, &fx.current_root, &signed_in(OWN_BACKEND_ID)).unwrap();
    assert!(unlabelled.is_empty());

    claim(&fx.source_root, OWN_BACKEND_ID);
    let sources =
        scan_sources(&fx.config_dir, &fx.current_root, &signed_in(OWN_BACKEND_ID)).unwrap();
    assert_eq!(sources.len(), 1);
    let source = &sources[0];
    assert_eq!(source.conversation_count, 3);
    assert_eq!(source.skill_count, 2);
    assert_eq!(source.task_count, 1);
    assert_eq!(source.last_activity_at, Some(300));
    assert!(!source.schema_too_new);
    assert!(source.schema_version > 0);
    assert!(source.matches_current_account);
    assert_eq!(source.backend_user_id.as_deref(), Some(OWN_BACKEND_ID));

    // 未登录（没有后端账号 ID）时同样一个都不返回。
    let anonymous =
        scan_sources(&fx.config_dir, &fx.current_root, &CurrentAccount::default()).unwrap();
    assert!(anonymous.is_empty());
}

/// 只有「同租户 + 同后端账号 ID」的目录被返回；登录名、目录哈希、他人、他租户、
/// 归属不明的目录全部不返回，也不带出他人的登录名 / 后端账号 ID。
#[test]
fn scan_returns_only_current_account_sources() {
    let fx = fixture();
    // 本人：同租户，`identity_scope_alias` 把目录映射到当前后端 ID，并记录了登录名。
    let own_hash = user_id_to_hash("scope-own");
    let own = tenant_user_root(&fx.config_dir, DEFAULT_TENANT_ID, &own_hash);
    std::fs::create_dir_all(own.join(CONVERSATIONS)).unwrap();
    alias(&fx.config_dir, "scope-own", OWN_BACKEND_ID);
    {
        let conn = open_system_db(&fx.config_dir).unwrap();
        record_scope_owner(&conn, "Alice", "scope-own", DEFAULT_TENANT_ID).unwrap();
        // 旧规则下「登录名相同」即算本人；新规则不再认这条线索。
        record_scope_owner(&conn, "Alice", "scope-b", DEFAULT_TENANT_ID).unwrap();
    }
    let by_name = tenant_user_root(
        &fx.config_dir,
        DEFAULT_TENANT_ID,
        &user_id_to_hash("scope-b"),
    );
    std::fs::rename(&fx.source_root, &by_name).unwrap();
    // 同租户、不同后端账号 ID。
    let same_tenant_other_user =
        tenant_user_root(&fx.config_dir, DEFAULT_TENANT_ID, "eeeeeeeeeeeeeeee");
    claim(&same_tenant_other_user, OTHER_BACKEND_ID);
    std::fs::create_dir_all(same_tenant_other_user.join(TASKS)).unwrap();
    // 另一租户，即使后端账号 ID 相同。
    let other_tenant = tenant_user_root(&fx.config_dir, OTHER_TENANT_ID, "eeeeeeeeeeeeeeee");
    claim(&other_tenant, OWN_BACKEND_ID);
    std::fs::create_dir_all(other_tenant.join(CONVERSATIONS)).unwrap();
    // v0 扁平目录，名字就是当前 scope 哈希（旧规则下算本人）。
    let by_hash = fx.config_dir.join(CURRENT_HASH);
    std::fs::create_dir_all(by_hash.join(SKILLS)).unwrap();
    // 归属不明：没有任何后端账号 ID 标签的设备目录。
    let stranger = tenant_user_root(&fx.config_dir, DEFAULT_TENANT_ID, "ffffffffffffffff");
    std::fs::create_dir_all(stranger.join(TASKS)).unwrap();

    assert_eq!(candidate_roots(&fx.config_dir, &fx.current_root).len(), 6);
    let sources =
        scan_sources(&fx.config_dir, &fx.current_root, &signed_in(OWN_BACKEND_ID)).unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(Path::new(&sources[0].root), own);
    assert!(sources[0].matches_current_account);
    assert_eq!(sources[0].owner_username.as_deref(), Some("alice"));
    assert_eq!(sources[0].backend_user_id.as_deref(), Some(OWN_BACKEND_ID));

    // 换成另一个账号登录：只看到它自己的目录，看不到 Alice 的登录名和 ID。
    let other = scan_sources(
        &fx.config_dir,
        &fx.current_root,
        &signed_in(OTHER_BACKEND_ID),
    )
    .unwrap();
    assert_eq!(other.len(), 1);
    assert_eq!(Path::new(&other[0].root), same_tenant_other_user);
    assert!(other.iter().all(|source| {
        source.owner_username.as_deref() != Some("alice")
            && source.backend_user_id.as_deref() != Some(OWN_BACKEND_ID)
    }));
}

#[test]
fn scan_includes_legacy_flat_roots_and_skips_noise() {
    let fx = fixture();
    let legacy = fx.config_dir.join("cccccccccccccccc");
    std::fs::create_dir_all(legacy.join(CONVERSATIONS)).unwrap();
    // 非 hash 形状的目录与空目录都不算候选。
    std::fs::create_dir_all(fx.config_dir.join("tenants-backup")).unwrap();
    std::fs::create_dir_all(fx.config_dir.join("dddddddddddddddd")).unwrap();

    let roots = candidate_roots(&fx.config_dir, &fx.current_root);
    let legacy_entry = roots
        .iter()
        .find(|r| r.legacy_flat)
        .expect("legacy flat root must be listed");
    assert_eq!(legacy_entry.root, legacy);
    assert_eq!(roots.len(), 2);
}

#[test]
fn resolve_source_rejects_current_root_and_foreign_paths() {
    let fx = fixture();
    let ok = resolve_source(
        &fx.config_dir,
        &fx.current_root,
        &fx.source_root.to_string_lossy(),
    );
    assert!(ok.is_ok());
    let current = resolve_source(
        &fx.config_dir,
        &fx.current_root,
        &fx.current_root.to_string_lossy(),
    );
    assert_eq!(current.unwrap_err().code, super::codes::SOURCE_REJECTED);
    let foreign = resolve_source(&fx.config_dir, &fx.current_root, "C:/Windows");
    assert_eq!(foreign.unwrap_err().code, super::codes::SOURCE_REJECTED);
}
