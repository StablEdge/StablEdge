//! Reset 预览与数据库初始化：计划按域注册表派生、哈希绑定账号与凭据数、账号主题随账号删。
use super::*;
use tempfile::tempdir;

fn scope(user_root: &Path, user_key: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: "tenant".into(),
        tenant_id: "tenant".into(),
        principal_key: format!("p2_{user_key}"),
        storage_tenant_key: "tenant".into(),
        storage_user_key: user_key.into(),
        hash_version: 2,
        user_id: user_key.into(),
        user_hash: user_key.into(),
        user_root: user_root.to_path_buf(),
    }
}

#[test]
fn initialize_databases_creates_user_db() {
    let dir = tempdir().unwrap();
    let config = dir.path().join("cfg");
    let user = dir.path().join("user");
    std::fs::create_dir_all(&user).unwrap();
    initialize_databases(&config, &user).expect("init");
    assert!(user.join("user.db").exists());
}

#[test]
fn initialize_databases_preserves_legacy_json_import_sources() {
    let dir = tempdir().unwrap();
    let config = dir.path().join("cfg");
    let user = dir.path().join("user");
    std::fs::create_dir_all(user.join(paths::CONVERSATIONS)).unwrap();
    std::fs::write(user.join("preferences.json"), b"{}").unwrap();
    std::fs::write(user.join(paths::CONVERSATIONS).join("index.json"), b"[]").unwrap();

    initialize_databases(&config, &user).expect("initialization should only ensure DB");

    assert!(user.join("user.db").exists());
    assert!(user.join("preferences.json").exists());
    assert!(user.join(paths::CONVERSATIONS).join("index.json").exists());
}

#[test]
fn reset_plan_is_derived_from_registry_and_preserves_external_targets() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let kb = dir.path().join("external-kb");
    std::fs::create_dir_all(user_root.join("conversations")).unwrap();
    std::fs::create_dir_all(&kb).unwrap();
    let mut config = UserConfig::default_config(&user_root);
    config.knowledge_base_path = kb.clone();
    config.workspace_paths = vec![dir.path().join("workspace")];

    let plan = build_reset_plan(&scope(&user_root, "user-a"), &config, 4).unwrap();

    let registry_delete_ids = STORAGE_DOMAINS
        .iter()
        .filter(|domain| domain.scope == ScopeKind::TenantUser)
        .map(|domain| domain.id)
        .collect::<Vec<_>>();
    assert_eq!(
        plan.delete_domains
            .iter()
            .map(|item| item.domain_id.as_str())
            .collect::<Vec<_>>(),
        registry_delete_ids
    );
    assert!(plan
        .delete_domains
        .iter()
        .find(|item| item.domain_id == "user.conversations")
        .is_some_and(|item| item.present));
    assert!(plan
        .delete_domains
        .iter()
        .find(|item| item.domain_id == "composite.enterprise_skill")
        .is_some_and(|item| !item.present));
    assert!(plan
        .frontend_domain_ids
        .iter()
        .any(|id| id == "frontend.persist_keys"));
    let table_present = |plan: &StorageResetPlan| {
        plan.delete_domains
            .iter()
            .find(|item| item.domain_id == "user.thread_backup")
            .is_some_and(|item| item.present)
    };
    assert!(!table_present(&plan));

    std::fs::write(user_root.join(crate::storage::db::USER_DB_FILE), b"").unwrap();
    let with_db = build_reset_plan(&scope(&user_root, "user-a"), &config, 4).unwrap();
    assert!(with_db
        .delete_domains
        .iter()
        .find(|item| item.domain_id == "composite.enterprise_skill")
        .is_some_and(|item| item.present));
    // 按表登记的域跟着 user.db 文件是否存在。
    assert!(table_present(&with_db));
    assert_ne!(with_db.plan_hash, plan.plan_hash);
    assert!(plan
        .preserved_external
        .iter()
        .find(|item| item.domain_id == "external.knowledge_base")
        .is_some_and(|item| item.paths == vec![kb.to_string_lossy().to_string()]));
    assert_eq!(plan.keyring_items_to_clear, 4);
    assert_eq!(plan.registry_version, STORAGE_DOMAIN_REGISTRY_VERSION);
    assert_eq!(plan.plan_hash.len(), 64);
}

#[test]
fn reset_plan_hash_is_bound_to_scope_and_credential_count() {
    let dir = tempdir().unwrap();
    let config = UserConfig::default_config(dir.path());
    let first = build_reset_plan(&scope(dir.path(), "user-a"), &config, 1).unwrap();
    let other_scope = build_reset_plan(&scope(dir.path(), "user-b"), &config, 1).unwrap();
    let other_count = build_reset_plan(&scope(dir.path(), "user-a"), &config, 2).unwrap();

    assert_ne!(first.plan_hash, other_scope.plan_hash);
    assert_ne!(first.plan_hash, other_count.plan_hash);
}

/// 账号主题随账号删；设备级登录页副本不归账号重置管（换账号后登录页照旧）。
#[test]
fn reset_plan_deletes_account_themes_but_not_the_login_copy() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    std::fs::create_dir_all(user_root.join("themes")).unwrap();
    let config = UserConfig::default_config(&user_root);
    let plan = build_reset_plan(&scope(&user_root, "user-a"), &config, 0).unwrap();
    assert!(plan
        .delete_domains
        .iter()
        .find(|item| item.domain_id == "user.ui_theme")
        .is_some_and(|item| item.present && item.location == "<user_root>/themes"));
    assert!(!plan
        .delete_domains
        .iter()
        .any(|item| item.domain_id == "machine.login_theme"));
    assert!(!plan
        .manual_cleanup_domain_ids
        .iter()
        .any(|id| id == "machine.login_theme"));
}
