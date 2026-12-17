//! 阿尔法阶段：清理旧 JSON/沙盒结构，初始化 SQLite 新结构。

use super::db::{open_system_db, open_user_db};
use super::domains::{
    AdapterKind, Lifecycle, ScopeKind, StorageDomainDefinition, STORAGE_DOMAINS,
    STORAGE_DOMAIN_REGISTRY_VERSION,
};
use crate::security::{skill_script::snapshot_cache::snapshot_present, UserConfig};
#[cfg(test)]
use crate::state::paths;
use crate::state::AccountScopeSnapshot;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// 外部引用的保留项与账号内知识库的删除项单独成块。
#[path = "reset_external.rs"]
mod external;
use external::{
    account_knowledge_base_delete_item, external_plan_items, knowledge_base_inside_user_root,
};

pub const RESET_PLAN_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResetDomainPlanItem {
    pub domain_id: String,
    pub owner: String,
    pub location: String,
    pub present: bool,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResetExternalPlanItem {
    pub domain_id: String,
    pub paths: Vec<String>,
    pub availability: String,
}

#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageResetPlan {
    pub plan_version: u32,
    pub registry_version: u32,
    pub plan_hash: String,
    pub delete_domains: Vec<ResetDomainPlanItem>,
    /// 前端 scoped storage 域：Reset 成功后由前端按账号前缀清理。
    pub frontend_domain_ids: Vec<String>,
    pub preserved_external: Vec<ResetExternalPlanItem>,
    pub keyring_items_to_clear: usize,
    pub manual_cleanup_domain_ids: Vec<String>,
}

/// 按表登记的域（`<user_root>/user.db#表名`）落在这个分隔符前的文件里。
const TABLE_FRAGMENT: char = '#';

fn resolve_user_location(location: &str, user_root: &Path) -> Option<PathBuf> {
    let suffix = location.strip_prefix("<user_root>")?;
    let suffix = suffix.split(TABLE_FRAGMENT).next().unwrap_or_default();
    if suffix.contains('*') || suffix.contains(" + ") {
        return None;
    }
    let suffix = suffix.trim_start_matches(['/', '\\']);
    Some(if suffix.is_empty() {
        user_root.to_path_buf()
    } else {
        user_root.join(suffix)
    })
}

/// Composite 域没有单一路径：只要任一账号内子域存在，就随 `<user_root>` 一并删除。
fn domain_present(domain: &StorageDomainDefinition, user_root: &Path) -> bool {
    if domain.adapter == AdapterKind::Composite {
        return domain
            .dependencies
            .iter()
            .filter_map(|id| STORAGE_DOMAINS.iter().find(|candidate| candidate.id == *id))
            .filter(|dependency| dependency.scope == ScopeKind::TenantUser)
            .any(|dependency| domain_present(dependency, user_root));
    }
    resolve_user_location(domain.location, user_root).is_some_and(|path| path.exists())
}

pub fn build_reset_plan(
    scope: &AccountScopeSnapshot,
    config: &UserConfig,
    keyring_items_to_clear: usize,
) -> Result<StorageResetPlan, String> {
    let mut delete_domains = STORAGE_DOMAINS
        .iter()
        .filter(|domain| domain.scope == ScopeKind::TenantUser)
        .map(|domain| ResetDomainPlanItem {
            domain_id: domain.id.to_owned(),
            owner: domain.owner.to_owned(),
            location: domain.location.to_owned(),
            present: domain_present(domain, &scope.user_root) || snapshot_present(domain.id, scope),
            sensitive: domain.sensitive,
        })
        .collect::<Vec<_>>();
    if knowledge_base_inside_user_root(config, &scope.user_root) {
        delete_domains.extend(account_knowledge_base_delete_item(config));
    }
    let frontend_domain_ids = STORAGE_DOMAINS
        .iter()
        .filter(|domain| {
            domain.scope == ScopeKind::Frontend && domain.lifecycle == Lifecycle::Active
        })
        .map(|domain| domain.id.to_owned())
        .collect::<Vec<_>>();
    let preserved_external = external_plan_items(config, &scope.user_root);
    let mut manual_cleanup_domain_ids = STORAGE_DOMAINS
        .iter()
        .filter(|domain| {
            domain.scope == ScopeKind::Machine && domain.lifecycle == Lifecycle::Legacy
        })
        .map(|domain| domain.id.to_owned())
        .collect::<Vec<_>>();
    // This legacy global key can still be referenced by historical accounts, so current-account
    // Reset must never delete it automatically.
    manual_cleanup_domain_ids.push("keyring.legacy_global_browser_vault".to_owned());

    let hash_payload = serde_json::to_vec(&(
        RESET_PLAN_VERSION,
        STORAGE_DOMAIN_REGISTRY_VERSION,
        &scope.storage_tenant_key,
        &scope.storage_user_key,
        &delete_domains,
        &frontend_domain_ids,
        &preserved_external,
        keyring_items_to_clear,
        &manual_cleanup_domain_ids,
    ))
    .map_err(|error| format!("serialize reset plan: {error}"))?;
    let plan_hash = Sha256::digest(hash_payload)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(StorageResetPlan {
        plan_version: RESET_PLAN_VERSION,
        registry_version: STORAGE_DOMAIN_REGISTRY_VERSION,
        plan_hash,
        delete_domains,
        frontend_domain_ids,
        preserved_external,
        keyring_items_to_clear,
        manual_cleanup_domain_ids,
    })
}

/// 初始化 `system.db` + `user.db`。`projects_home` 必须由账号首次配置流程写入。
///
/// 只确保库存在与 schema 最新；不得删除旧 JSON 或 live `user.db`。旧
/// `preferences.json` / `conversations/*.json` 仍作为一次性导入源，清理必须等各域确认
/// 导入成功后由专门 GC 切片处理。
pub fn initialize_databases(config_dir: &Path, user_root: &Path) -> Result<(), String> {
    open_system_db(config_dir).map_err(|e| format!("open system.db: {e}"))?;
    open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    Ok(())
}

/// 重置时删掉整个 `<user_root>`。先关池里这个账号的 user.db 连接：Windows 上句柄开着删不掉库文件。
pub fn remove_user_root(user_root: &Path) -> std::io::Result<()> {
    super::db::user_db_pool::evict(user_root);
    std::fs::remove_dir_all(user_root)
}

#[cfg(test)]
#[path = "reset_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "reset_kb_tests.rs"]
mod kb_tests;
