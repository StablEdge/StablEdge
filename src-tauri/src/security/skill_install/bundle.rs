//! Skill 合集服务（契约 §2 / §4）：列表、整组启停、整组卸载。
//!
//! - 启停：真相源是 `skill_registry.enabled`，先一个事务写库，再经 [`notify_sidecar_enabled`]
//!   推送（patch + 按库补推）；推送失败只 `WARN`，不回滚。
//! - 卸载：先按 [`plan_bundle_uninstall`] 把成员分成「删除」与「只移出」；要删的目录移入隔离区
//!   → reload 一次 → 一个注册表事务收尾；任何一步失败把所有目录还原并再 reload，返回
//!   `BatchRolledBack`（还原不完整时 `RollbackFailed`）。只移出的成员目录与 registry 行都不碰。
//! - 企业已发布成员的拒绝（行为 #8）放在命令层（需要 `AppState`），这里不判断。

use super::bundle_constants::{
    BUNDLE_UNINSTALL_KEEP_SOURCES, REASON_BUNDLE_ENABLED, REASON_BUNDLE_UNINSTALL,
};
use super::bundle_notify::notify_sidecar_enabled;
use super::bundle_store::{
    bundle_member_rows, bundle_summary, commit_bundle_uninstall_registry, list_bundle_summaries,
    set_members_enabled, BundleMemberRow,
};
use super::carrier::now_millis;
use super::uninstall::resolve_user_skill_dir;
use super::*;
use std::path::Path;

/// 已移入隔离区的成员目录：`(原位置, 隔离位置)`。
type Quarantined = Vec<(PathBuf, PathBuf)>;

fn restore_all(moved: &Quarantined) -> bool {
    moved.iter().rev().fold(true, |ok, (source, quarantine)| {
        fs::rename(quarantine, source).is_ok() && ok
    })
}

/// 成员目录相对用户 Skill 根目录的位置（直接复用单个卸载的 [`resolve_user_skill_dir`]）。
#[derive(Debug, PartialEq, Eq)]
enum MemberDir {
    /// `source_path` 为空，或目录已不在（`SourceUnavailable`）。
    Missing,
    /// 真实路径的父目录正是 `root`。
    Inside(PathBuf),
    /// 目录存在但不直接位于 `root` 下（`UnsafePath`，含经 `..` 或联接指到别处的）。
    Outside,
}

/// `root` 必须是已 canonicalize 的 `skills_dir/user`。
fn classify_member_dir(source_path: Option<&str>, root: &Path) -> MemberDir {
    let Some(path) = source_path.filter(|p| !p.is_empty()) else {
        return MemberDir::Missing;
    };
    match resolve_user_skill_dir(path, root) {
        Ok(source) => MemberDir::Inside(source),
        Err(SkillInstallError::UnsafePath) => MemberDir::Outside,
        Err(_) => MemberDir::Missing,
    }
}

/// 整组卸载计划。`removed` 是真正卸载的成员（删 registry 行），`dirs` 是其中要移入隔离区的目录；
/// 其余成员只随合集删除而移出，目录与 registry 行都保留。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct UninstallPlan {
    pub dirs: Vec<PathBuf>,
    pub removed: Vec<BundleMemberRow>,
    pub kept: usize,
}

/// 来源归别的通道管的成员（含旧版本留下的 `is_builtin` 标记）：整组卸载只移出。
fn kept_by_source(member: &BundleMemberRow) -> bool {
    member.is_builtin
        || member
            .source
            .as_deref()
            .is_some_and(|source| BUNDLE_UNINSTALL_KEEP_SOURCES.contains(&source))
}

/// 按「可删除」判定每个成员（任何来源都能归类进合集，但只有用户自己装的才会被卸载）：
/// - registry 行已不在：没有 `source_path`，绝不碰任何目录（不进 `dirs`），只做幂等的注册表收尾；
/// - 内置 / [`BUNDLE_UNINSTALL_KEEP_SOURCES`] 来源：只移出；
/// - 其余来源：目录正好在 `user_skills` 下才删（与单个卸载同一规则）；目录已不在只删注册表行；
///   目录在别处（外部 agent 目录等）只移出，绝不删。
pub(super) fn plan_bundle_uninstall(
    members: &[BundleMemberRow],
    user_skills: &Path,
) -> UninstallPlan {
    // 用户目录不存在时没有成员能算「在其下」，原样比较即可。
    let root = fs::canonicalize(user_skills).unwrap_or_else(|_| user_skills.to_path_buf());
    let mut plan = UninstallPlan::default();
    for member in members {
        if member.source.is_none() {
            plan.removed.push(member.clone());
            continue;
        }
        if kept_by_source(member) {
            plan.kept += 1;
            continue;
        }
        match classify_member_dir(member.source_path.as_deref(), &root) {
            MemberDir::Inside(dir) => {
                plan.dirs.push(dir);
                plan.removed.push(member.clone());
            }
            MemberDir::Missing => plan.removed.push(member.clone()),
            MemberDir::Outside => plan.kept += 1,
        }
    }
    plan
}

/// 逐个移入 `quarantine_root/<序号>`；中途失败把已移动的还原。
pub(super) fn quarantine_dirs(
    dirs: &[PathBuf],
    quarantine_root: &Path,
) -> Result<Quarantined, SkillInstallError> {
    fs::create_dir_all(quarantine_root)?;
    let mut moved: Quarantined = Vec::with_capacity(dirs.len());
    for (index, source) in dirs.iter().enumerate() {
        let target = quarantine_root.join(index.to_string());
        if let Err(error) = fs::rename(source, &target) {
            let restored = restore_all(&moved);
            let _ = fs::remove_dir_all(quarantine_root);
            return Err(if restored {
                SkillInstallError::Io(error)
            } else {
                SkillInstallError::RollbackFailed
            });
        }
        moved.push((source.clone(), target));
    }
    Ok(moved)
}

impl SkillInstallService {
    pub async fn list_bundles(&self) -> Result<Vec<SkillBundleSummary>, SkillInstallError> {
        let account = self.active_account()?;
        list_bundle_summaries(&account.user_root).map_err(|_| SkillInstallError::RegistrySyncFailed)
    }

    pub async fn set_bundle_enabled(
        &self,
        bundle_id: &str,
        enabled: bool,
    ) -> Result<SkillBundleSummary, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _commit_guard = self.commit_lock.lock().await;
        let names = set_members_enabled(&account.user_root, bundle_id, enabled, now_millis())
            .map_err(|_| SkillInstallError::RegistrySyncFailed)?
            .ok_or(SkillInstallError::BundleNotFound)?;
        match self.sidecar_generation().await {
            Ok(generation) => {
                if let Err(error) =
                    notify_sidecar_enabled(generation, &account.user_root, &names, enabled).await
                {
                    tracing::warn!(
                        code = "SKILL_BUNDLE_NOTIFY_FAILED",
                        "bundle enabled-state push failed: {error}"
                    );
                }
            }
            Err(_) => tracing::warn!(
                code = "SKILL_BUNDLE_NOTIFY_SKIPPED",
                "sidecar not ready; bundle enabled-state will sync on next ready push"
            ),
        }
        let summary = bundle_summary(&account.user_root, bundle_id)
            .map_err(|_| SkillInstallError::RegistrySyncFailed)?
            .ok_or(SkillInstallError::BundleNotFound)?;
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: REASON_BUNDLE_ENABLED.to_string(),
            synced_count: summary.member_count,
        });
        Ok(summary)
    }

    /// 合集成员的 uuid（命令层逐个做企业发布检查用）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn bundle_member_uuids(
        &self,
        bundle_id: &str,
    ) -> Result<Vec<String>, SkillInstallError> {
        let account = self.active_account()?;
        let rows = bundle_member_rows(&account.user_root, bundle_id)
            .map_err(|_| SkillInstallError::RegistrySyncFailed)?
            .ok_or(SkillInstallError::BundleNotFound)?;
        Ok(rows.into_iter().map(|row| row.skill_uuid).collect())
    }

    pub async fn uninstall_bundle(&self, bundle_id: &str) -> Result<u32, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _commit_guard = self.commit_lock.lock().await;
        let members = bundle_member_rows(&account.user_root, bundle_id)
            .map_err(|_| SkillInstallError::RegistrySyncFailed)?
            .ok_or(SkillInstallError::BundleNotFound)?;
        let plan = plan_bundle_uninstall(&members, &account.skills_dir.join(USER_SKILLS_DIR));
        let quarantine_root = account.staging_root.join(format!(
            "uninstall-bundle-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let moved = quarantine_dirs(&plan.dirs, &quarantine_root)?;

        let committed = match self.reload_and_sync(&account).await {
            Ok(count) => {
                commit_bundle_uninstall_registry(&account.user_root, bundle_id, &plan.removed)
                    .map(|()| count)
                    .map_err(|_| SkillInstallError::RegistrySyncFailed)
            }
            Err(error) => Err(error),
        };
        let synced_count = match committed {
            Ok(count) => count,
            Err(_) => {
                let restored = restore_all(&moved);
                let resynced = self.reload_and_sync(&account).await;
                let _ = fs::remove_dir_all(&quarantine_root);
                if !restored || resynced.is_err() {
                    return Err(SkillInstallError::RollbackFailed);
                }
                return Err(SkillInstallError::BatchRolledBack);
            }
        };
        let _ = fs::remove_dir_all(&quarantine_root);
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: REASON_BUNDLE_UNINSTALL.to_string(),
            synced_count,
        });
        tracing::info!(
            code = "SKILL_BUNDLE_UNINSTALLED",
            removed = plan.removed.len(),
            kept = plan.kept,
            synced_count,
            "Skill bundle uninstalled"
        );
        Ok(synced_count)
    }
}

#[cfg(test)]
#[path = "bundle_tests.rs"]
mod tests;
