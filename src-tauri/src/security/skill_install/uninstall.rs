use super::{
    commit_uninstall_registry, list_skills, SkillInstallError, SkillInstallService,
    SkillUninstallRequest, SkillUninstallResult, SkillsRegistryChangedPayload, USER_SKILLS_DIR,
};
use std::fs;
use std::path::{Path, PathBuf};

/// 单个卸载与整组卸载共用的「能不能删」路径判定：先 canonicalize 成真实路径（解开 `..`、联接、
/// 符号链接），父目录必须正是已 canonicalize 的 `skills_dir/user`，否则 `UnsafePath`；目录已不在时
/// `SourceUnavailable`。
pub(super) fn resolve_user_skill_dir(
    source_path: &str,
    user_skills_canonical: &Path,
) -> Result<PathBuf, SkillInstallError> {
    let source = fs::canonicalize(source_path).map_err(|_| SkillInstallError::SourceUnavailable)?;
    if source.parent() != Some(user_skills_canonical) {
        return Err(SkillInstallError::UnsafePath);
    }
    Ok(source)
}

impl SkillInstallService {
    pub async fn rescan(&self) -> Result<u32, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _guard = self.commit_lock.lock().await;
        let synced_count = self.reload_and_sync(&account).await?;
        super::carrier::backfill_after_sync(&account.user_root).await;
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: "rescan".to_string(),
            synced_count,
        });
        Ok(synced_count)
    }

    pub async fn uninstall(
        &self,
        request: SkillUninstallRequest,
    ) -> Result<SkillUninstallResult, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _guard = self.commit_lock.lock().await;
        let row = list_skills(&account.user_root)
            .map_err(|_| SkillInstallError::RegistrySyncFailed)?
            .into_iter()
            .find(|row| row.name == request.name);
        let Some(row) = row else {
            return Ok(SkillUninstallResult {
                uninstalled: false,
                name: request.name,
                synced_count: 0,
            });
        };
        if row.is_builtin || row.source_path.is_empty() {
            return Err(SkillInstallError::CandidateInvalid);
        }
        let user_skills = account.skills_dir.join(USER_SKILLS_DIR);
        let user_skills_canonical =
            fs::canonicalize(&user_skills).map_err(SkillInstallError::Io)?;
        let source = resolve_user_skill_dir(&row.source_path, &user_skills_canonical)?;
        fs::create_dir_all(&account.staging_root)?;
        let transaction_id = uuid::Uuid::new_v4().simple().to_string();
        let quarantine = account
            .staging_root
            .join(format!("uninstall-{transaction_id}"));
        fs::rename(&source, &quarantine)?;

        let synced_count = match self.reload_and_sync(&account).await {
            Ok(count) => count,
            Err(error) => {
                let restored = fs::rename(&quarantine, &source).is_ok();
                let restore_sync = self.reload_and_sync(&account).await;
                if !restored || restore_sync.is_err() {
                    return Err(SkillInstallError::RollbackFailed);
                }
                return Err(error);
            }
        };
        if commit_uninstall_registry(&account.user_root, &row.name, &row.uuid).is_err() {
            let restored = fs::rename(&quarantine, &source).is_ok();
            let restore_sync = self.reload_and_sync(&account).await;
            if !restored || restore_sync.is_err() {
                return Err(SkillInstallError::RollbackFailed);
            }
            return Err(SkillInstallError::RegistrySyncFailed);
        }
        let _ = fs::remove_dir_all(&quarantine);
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: "uninstall".to_string(),
            synced_count,
        });
        Ok(SkillUninstallResult {
            uninstalled: true,
            name: row.name,
            synced_count,
        })
    }
}
