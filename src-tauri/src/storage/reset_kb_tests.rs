//! Reset 预览里的知识库归类（0.4.5 P0）：账号内知识库随 `<user_root>` 删除，外置知识库保留。
use super::external::KNOWLEDGE_BASE_DOMAIN_ID;
use super::*;
use crate::storage::paths_ext::default_kb_path;
use tempfile::tempdir;

const USER_KEY: &str = "user-a";
const KEYRING_ITEMS: usize = 1;

fn scope(user_root: &Path) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: "tenant".into(),
        tenant_id: "tenant".into(),
        principal_key: format!("p2_{USER_KEY}"),
        storage_tenant_key: "tenant".into(),
        storage_user_key: USER_KEY.into(),
        hash_version: 2,
        user_id: USER_KEY.into(),
        user_hash: USER_KEY.into(),
        user_root: user_root.to_path_buf(),
    }
}

fn kb_delete_item(plan: &StorageResetPlan) -> Option<&ResetDomainPlanItem> {
    plan.delete_domains
        .iter()
        .find(|item| item.domain_id == KNOWLEDGE_BASE_DOMAIN_ID)
}

fn kb_preserved(plan: &StorageResetPlan) -> bool {
    plan.preserved_external
        .iter()
        .any(|item| item.domain_id == KNOWLEDGE_BASE_DOMAIN_ID)
}

#[test]
fn account_default_kb_is_listed_for_deletion_not_preserved() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let kb = default_kb_path(&user_root);
    std::fs::create_dir_all(&kb).unwrap();
    let config = UserConfig::default_config(&user_root);

    let plan = build_reset_plan(&scope(&user_root), &config, KEYRING_ITEMS).unwrap();

    assert!(
        !kb_preserved(&plan),
        "账号内知识库会随 user_root 删除，不能报保留"
    );
    let item = kb_delete_item(&plan).expect("账号内知识库必须出现在删除项里");
    assert!(item.present);
    assert_eq!(item.location, kb.to_string_lossy());
    // 其他外置引用（工作区、插件数据等）仍按原样列为保留。
    assert!(plan
        .preserved_external
        .iter()
        .any(|item| item.domain_id == "external.workspace_paths"));
}

#[test]
fn account_default_kb_absent_on_disk_is_still_listed_as_absent_delete_item() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let config = UserConfig::default_config(&user_root);

    let plan = build_reset_plan(&scope(&user_root), &config, KEYRING_ITEMS).unwrap();

    assert!(!kb_preserved(&plan));
    assert!(kb_delete_item(&plan).is_some_and(|item| !item.present));
}

#[test]
fn external_kb_stays_preserved_and_is_not_deleted() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let external = dir.path().join("external-kb");
    std::fs::create_dir_all(&external).unwrap();
    let mut config = UserConfig::default_config(&user_root);
    config.knowledge_base_path = external.clone();

    let plan = build_reset_plan(&scope(&user_root), &config, KEYRING_ITEMS).unwrap();

    assert!(kb_delete_item(&plan).is_none());
    let preserved = plan
        .preserved_external
        .iter()
        .find(|item| item.domain_id == KNOWLEDGE_BASE_DOMAIN_ID)
        .expect("外置知识库列为保留");
    assert_eq!(
        preserved.paths,
        vec![external.to_string_lossy().to_string()]
    );
    assert_eq!(preserved.availability, "available");
}

/// 前缀相同但不在 `<user_root>` 之下的同级目录仍算外置。
#[test]
fn sibling_dir_sharing_user_root_prefix_counts_as_external() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let mut config = UserConfig::default_config(&user_root);
    config.knowledge_base_path = dir.path().join("user-kb");

    let plan = build_reset_plan(&scope(&user_root), &config, KEYRING_ITEMS).unwrap();

    assert!(kb_preserved(&plan));
    assert!(kb_delete_item(&plan).is_none());
}
