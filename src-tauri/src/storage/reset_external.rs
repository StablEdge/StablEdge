//! Reset 计划里的外部引用：哪些登记为外部的数据保留不动，账号内知识库何时转入删除项。

use super::{ResetDomainPlanItem, ResetExternalPlanItem};
use crate::security::UserConfig;
use crate::storage::domains::{ScopeKind, STORAGE_DOMAINS};
use std::path::Path;

/// 知识库登记域；它通常是外置引用，但 0.4.5 起账号默认知识库落在 `<user_root>` 内。
pub(super) const KNOWLEDGE_BASE_DOMAIN_ID: &str = "external.knowledge_base";

/// 知识库落在 `<user_root>` 内（账号默认 `<user_root>/KnowledgeBase`）时，Reset 删除
/// `<user_root>` 会一并删掉它，预览必须如实列进删除项，不能再报"保留"。
pub(super) fn knowledge_base_inside_user_root(config: &UserConfig, user_root: &Path) -> bool {
    crate::storage::paths_ext::path_within(&config.knowledge_base_path, user_root)
}

/// 账号内知识库的删除项：owner / sensitive 沿用登记域，location 给出实际路径。
pub(super) fn account_knowledge_base_delete_item(
    config: &UserConfig,
) -> Option<ResetDomainPlanItem> {
    let domain = STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == KNOWLEDGE_BASE_DOMAIN_ID)?;
    Some(ResetDomainPlanItem {
        domain_id: domain.id.to_owned(),
        owner: domain.owner.to_owned(),
        location: config.knowledge_base_path.to_string_lossy().to_string(),
        present: config.knowledge_base_path.exists(),
        sensitive: domain.sensitive,
    })
}

pub(super) fn external_plan_items(
    config: &UserConfig,
    user_root: &Path,
) -> Vec<ResetExternalPlanItem> {
    let kb_inside_user_root = knowledge_base_inside_user_root(config, user_root);
    STORAGE_DOMAINS
        .iter()
        .filter(|domain| domain.scope == ScopeKind::External)
        .filter(|domain| !(kb_inside_user_root && domain.id == KNOWLEDGE_BASE_DOMAIN_ID))
        .map(|domain| {
            let paths = match domain.id {
                KNOWLEDGE_BASE_DOMAIN_ID => {
                    vec![config.knowledge_base_path.to_string_lossy().to_string()]
                }
                "external.plugin_data" => config
                    .plugin_data_path
                    .as_ref()
                    .map(|path| vec![path.to_string_lossy().to_string()])
                    .unwrap_or_default(),
                "external.workspace_paths" => config
                    .workspace_paths
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect(),
                // Task output references are row-level and may point to many locations. Reset
                // preserves every target; the domain id remains visible even without enumerating
                // potentially sensitive paths in the preview.
                "external.task_outputs" => Vec::new(),
                _ => Vec::new(),
            };
            let availability = if paths.is_empty() {
                "reference_only"
            } else if paths.iter().all(|path| Path::new(path).exists()) {
                "available"
            } else {
                "unavailable"
            };
            ResetExternalPlanItem {
                domain_id: domain.id.to_owned(),
                paths,
                availability: availability.to_owned(),
            }
        })
        .collect()
}
