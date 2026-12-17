//! 批量提交（契约 §0.1 / 行为 #3 #4 #5）：同一预览里的多个候选一次落盘、一次 reload、
//! 一个注册表事务；任何一步失败整体回滚到提交前（目录与注册表），返回 `BatchRolledBack`。

use super::batch_tx::{commit_batch_registry, BundlePlan};
use super::bundle_constants::{
    MAX_BATCH_CANDIDATES, MAX_BUNDLE_NAME_CHARS, REASON_INSTALL_BATCH, REMOTE_SOURCE_TYPES,
};
use super::carrier::{
    backfill_after_sync, known_cli_skill_roots, now_millis, record_candidate_carriers,
};
use super::*;
use crate::storage::db::skill_bundle::{BUNDLE_KIND_CLI, BUNDLE_KIND_DIRECTORY, BUNDLE_KIND_REPO};
use std::collections::HashSet;
use std::path::Path;

/// 已切换到位的一个候选：回滚时按逆序恢复。
struct Switched {
    destination: PathBuf,
    backup: PathBuf,
    original: PathBuf,
    existed: bool,
}

/// 候选 id 非空、不重复、数量在上限内；合集名（若有）去空白后非空且不超长。
pub(super) fn validate_batch_request(
    request: &SkillInstallCommitManyRequest,
) -> Result<Option<String>, SkillInstallError> {
    let ids = &request.candidate_ids;
    if ids.is_empty() || ids.len() > MAX_BATCH_CANDIDATES {
        return Err(SkillInstallError::BatchInvalid);
    }
    let mut seen = HashSet::new();
    if ids
        .iter()
        .any(|id| id.trim().is_empty() || !seen.insert(id))
    {
        return Err(SkillInstallError::BatchInvalid);
    }
    let Some(bundle) = &request.bundle else {
        return Ok(None);
    };
    let name = bundle.name.trim();
    if name.is_empty() || name.chars().count() > MAX_BUNDLE_NAME_CHARS {
        return Err(SkillInstallError::BatchInvalid);
    }
    Ok(Some(name.to_string()))
}

/// 合集 kind：远程来源为 repo；本地目录在已知 CLI 目录下为 cli；其余为 directory。
pub(super) fn bundle_kind(
    source_type: &str,
    origin: Option<&Path>,
    cli_roots: &[PathBuf],
) -> String {
    if REMOTE_SOURCE_TYPES.contains(&source_type) {
        return BUNDLE_KIND_REPO.to_string();
    }
    let under_cli = origin.is_some_and(|dir| cli_roots.iter().any(|root| dir.starts_with(root)));
    let kind = if under_cli {
        BUNDLE_KIND_CLI
    } else {
        BUNDLE_KIND_DIRECTORY
    };
    kind.to_string()
}

fn rollback_all(switched: &[Switched]) -> bool {
    switched.iter().rev().fold(true, |ok, item| {
        rollback_switch(
            &item.destination,
            &item.backup,
            &item.original,
            item.existed,
        ) && ok
    })
}

impl SkillInstallService {
    pub async fn commit_many(
        &self,
        request: SkillInstallCommitManyRequest,
    ) -> Result<SkillInstallBatchResult, SkillInstallError> {
        let bundle_name = validate_batch_request(&request)?;
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _commit_guard = self.commit_lock.lock().await;
        self.prune_expired().await;
        let entry = self
            .previews
            .lock()
            .await
            .remove(&request.preview_token)
            .ok_or(SkillInstallError::PreviewTokenInvalid)?;
        let discard =
            |error: SkillInstallError| -> Result<SkillInstallBatchResult, SkillInstallError> {
                let _ = fs::remove_dir_all(&entry.preview_root);
                Err(error)
            };
        if entry.expires_at < unix_now() {
            return discard(SkillInstallError::PreviewTokenInvalid);
        }
        // 来源根只流式读一遍，来源哈希与各候选哈希都从同一张表推导（Q-75）。
        let recheck = recheck_source(entry.source_root.clone()).await?;
        if recheck.source_hash() != entry.source_hash {
            return discard(SkillInstallError::SourceChanged);
        }
        let mut chosen = Vec::with_capacity(request.candidate_ids.len());
        let mut names = HashSet::new();
        for id in &request.candidate_ids {
            let Some(candidate) = entry.candidates.iter().find(|c| &c.prepared.id == id) else {
                return discard(SkillInstallError::CandidateInvalid);
            };
            let fresh = recheck.candidate_hash(&candidate.prepared.relative_path);
            if fresh != candidate.prepared.candidate_hash {
                return discard(SkillInstallError::SourceChanged);
            }
            let Ok(slug) = safe_skill_name(&candidate.metadata.name) else {
                return discard(SkillInstallError::InvalidSkillName);
            };
            if !names.insert(slug.to_lowercase()) {
                return discard(SkillInstallError::BatchInvalid);
            }
            chosen.push((candidate.clone(), slug));
        }

        let user_skills = account.skills_dir.join(USER_SKILLS_DIR);
        fs::create_dir_all(&user_skills)?;
        let transaction_root = account
            .staging_root
            .join(format!("commit-many-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&transaction_root)?;
        let cleanup = || {
            let _ = fs::remove_dir_all(&transaction_root);
            let _ = fs::remove_dir_all(&entry.preview_root);
        };
        let mut switched: Vec<Switched> = Vec::with_capacity(chosen.len());
        for (index, (candidate, slug)) in chosen.iter().enumerate() {
            let item = Switched {
                destination: user_skills.join(slug),
                backup: transaction_root.join(format!("backup-{index}")),
                original: candidate.prepared.path.clone(),
                existed: user_skills.join(slug).exists(),
            };
            if let Err(error) =
                switch_into_place(&item, &transaction_root.join(format!("new-{index}")))
            {
                let rolled_back = rollback_all(&switched);
                cleanup();
                return Err(if rolled_back {
                    SkillInstallError::Io(error)
                } else {
                    SkillInstallError::RollbackFailed
                });
            }
            switched.push(item);
        }

        let installed: Vec<String> = chosen
            .iter()
            .map(|(c, _)| c.metadata.name.clone())
            .collect();
        let plan = bundle_name.map(|name| BundlePlan {
            bundle_id: uuid::Uuid::new_v4().to_string(),
            name,
            kind: bundle_kind(
                &entry.source_type,
                entry.origin_dir.as_deref(),
                &known_cli_skill_roots(),
            ),
            source_type: entry.source_type.clone(),
            source_ref: entry.source_ref.clone(),
        });
        let committed = match self.reload_and_sync(&account).await {
            Ok(count) => {
                commit_batch_registry(&account.user_root, &installed, plan.as_ref(), now_millis())
                    .map(|()| count)
                    .map_err(|_| SkillInstallError::RegistrySyncFailed)
            }
            Err(error) => Err(error),
        };
        let synced_count = match committed {
            Ok(count) => count,
            Err(_) => {
                let rolled_back = rollback_all(&switched);
                let restored = self.reload_and_sync(&account).await;
                cleanup();
                if !rolled_back || restored.is_err() {
                    return Err(SkillInstallError::RollbackFailed);
                }
                return Err(SkillInstallError::BatchRolledBack);
            }
        };
        for ((candidate, _), item) in chosen.iter().zip(&switched) {
            record_candidate_carriers(&account.user_root, &entry, candidate, &item.destination);
        }
        cleanup();
        backfill_after_sync(&account.user_root).await;
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: REASON_INSTALL_BATCH.to_string(),
            synced_count,
        });
        tracing::info!(
            code = "SKILL_INSTALL_BATCH_COMMITTED",
            installed = installed.len(),
            bundle = plan.is_some(),
            synced_count,
            "Skill batch install committed"
        );
        Ok(SkillInstallBatchResult {
            installed,
            bundle_id: plan.map(|p| p.bundle_id),
        })
    }
}

/// 候选移到事务暂存 → 旧目录挪到备份 → 暂存改名到目标。任何一步失败都把本候选还原。
fn switch_into_place(item: &Switched, stage: &Path) -> std::io::Result<()> {
    move_candidate_to_stage(&item.original, stage).map_err(|e| match e {
        SkillInstallError::Io(io) => io,
        other => std::io::Error::other(other.to_string()),
    })?;
    if item.existed {
        if let Err(error) = fs::rename(&item.destination, &item.backup) {
            let _ = fs::rename(stage, &item.original);
            return Err(error);
        }
    }
    if let Err(error) = fs::rename(stage, &item.destination) {
        if item.existed {
            let _ = fs::rename(&item.backup, &item.destination);
        }
        let _ = fs::rename(stage, &item.original);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod tests;
