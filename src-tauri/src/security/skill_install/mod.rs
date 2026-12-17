mod error;
mod helpers;
mod limits;
mod remote;
mod staging;
pub mod types;

pub use error::SkillInstallError;
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use limits::{StagingLimits, SKILL_MAX_FILES};
pub use remote::response_to_file;
pub use types::*;

use crate::commands::skills::db::{list_skills, set_skill_source};
use crate::commands::skills::sidecar_pull::{
    pull_sidecar_skills_to_db_strict, reload_sidecar_skills,
};
use helpers::*;
use session::{AccountBinding, PreviewEntry, ValidatedCandidate};
use staging::digest::recheck_source;
use std::sync::{Arc, RwLock as StdRwLock};
use std::time::Duration;
use std::{collections::HashMap, fs, path::PathBuf};
use tokio::sync::{Mutex, RwLock};

const PREVIEW_TTL: Duration = Duration::from_secs(10 * 60);
const USER_SKILLS_DIR: &str = "user";
type RegistryEmitter = Arc<dyn Fn(SkillsRegistryChangedPayload) + Send + Sync>;

pub struct SkillInstallService {
    config_dir: PathBuf,
    account: StdRwLock<AccountBinding>,
    /// 串行化账号换绑与所有可能触碰账号目录的异步操作。
    ///
    /// `rebind_account_scope`/`stop_all` 获得此锁后，既能等待旧 scope 的
    /// inflight 操作退出，也能阻止新操作在 teardown 与换绑之间进入。
    scope_gate: Mutex<()>,
    sidecar_generation: Arc<RwLock<Option<u64>>>,
    previews: Mutex<HashMap<String, PreviewEntry>>,
    commit_lock: Mutex<()>,
    emit_registry_changed: RegistryEmitter,
}

impl SkillInstallService {
    #[allow(clippy::too_many_arguments)] // 生命周期装配边界；字段均为独立安全作用域依赖。
    pub fn new(
        config_dir: PathBuf,
        user_hash: String,
        user_root: PathBuf,
        skills_dir: PathBuf,
        cache_dir: PathBuf,
        sidecar_generation: Arc<RwLock<Option<u64>>>,
        emit_registry_changed: RegistryEmitter,
    ) -> Self {
        let staging_root = cache_dir.join("skill_install");
        cleanup_stale_preview_dirs(&staging_root);
        Self {
            config_dir,
            account: StdRwLock::new(AccountBinding {
                user_hash,
                user_root,
                skills_dir,
                staging_root,
                active: true,
            }),
            scope_gate: Mutex::new(()),
            sidecar_generation,
            previews: Mutex::new(HashMap::new()),
            commit_lock: Mutex::new(()),
            emit_registry_changed,
        }
    }

    pub fn context(&self) -> SkillInstallContext {
        let account = self.account_snapshot();
        let install_root = account.skills_dir.join(USER_SKILLS_DIR);
        let mut locations = vec![
            (
                self.config_dir
                    .join("data")
                    .join("skills")
                    .join(USER_SKILLS_DIR),
                "legacy_data",
            ),
            (
                self.config_dir
                    .join(&account.user_hash)
                    .join("skills")
                    .join(USER_SKILLS_DIR),
                "legacy_account",
            ),
            (
                self.config_dir.join("skills").join(USER_SKILLS_DIR),
                "legacy_device",
            ),
        ];
        #[derive(serde::Deserialize)]
        struct LegacyUserConfig {
            mydata_path: Option<PathBuf>,
        }
        let legacy_config = self.config_dir.join("user_config.json");
        if let Ok(raw) = fs::read_to_string(legacy_config) {
            if let Ok(config) = serde_json::from_str::<LegacyUserConfig>(&raw) {
                if let Some(mydata) = config.mydata_path {
                    locations.push((mydata.join("skills").join(USER_SKILLS_DIR), "legacy_mydata"));
                }
            }
        }
        if let Some(home) = dirs::home_dir() {
            locations.extend(external_skill_locations(&home));
        }

        let current = fs::canonicalize(&install_root).unwrap_or_else(|_| install_root.clone());
        let mut seen = std::collections::HashSet::new();
        let legacy_sources = locations
            .into_iter()
            .filter_map(|(path, location_type)| {
                let canonical = fs::canonicalize(&path).ok()?;
                if canonical == current || !seen.insert(canonical.clone()) {
                    return None;
                }
                let candidate_count = count_skill_manifests(&canonical);
                (candidate_count > 0).then(|| SkillLegacySource {
                    path: canonical.to_string_lossy().to_string(),
                    location_type: location_type.to_string(),
                    candidate_count,
                })
            })
            .collect();
        SkillInstallContext {
            install_root: install_root.to_string_lossy().to_string(),
            legacy_sources,
        }
    }

    /// 在完整 teardown 后原子切换账号目录。
    ///
    /// 本方法先等待旧 scope 的所有 inflight 操作结束，再清除旧预览和 staging，
    /// 最后一次性发布新绑定。调用方无需在服务内部额外协调读写。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn rebind_account_scope(
        &self,
        user_hash: String,
        user_root: PathBuf,
        skills_dir: PathBuf,
        cache_dir: PathBuf,
    ) {
        let _scope_guard = self.scope_gate.lock().await;
        self.clear_sessions_locked().await;
        let staging_root = cache_dir.join("skill_install");
        cleanup_stale_preview_dirs(&staging_root);
        *self
            .account
            .write()
            .expect("skill install account lock poisoned") = AccountBinding {
            user_hash,
            user_root,
            skills_dir,
            staging_root,
            active: true,
        };
    }

    /// 等待 inflight 操作退出、清除会话并停用服务，供账号切换 teardown 使用。
    pub async fn stop_all(&self) {
        let _scope_guard = self.scope_gate.lock().await;
        self.clear_sessions_locked().await;
        self.account
            .write()
            .expect("skill install account lock poisoned")
            .active = false;
    }

    pub async fn commit(
        &self,
        request: SkillInstallCommitRequest,
    ) -> Result<SkillInstallCommitResult, SkillInstallError> {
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
        if entry.expires_at < unix_now() {
            let _ = fs::remove_dir_all(entry.preview_root);
            return Err(SkillInstallError::PreviewTokenInvalid);
        }
        let recheck = recheck_source(entry.source_root.clone()).await?;
        if recheck.source_hash() != entry.source_hash {
            let _ = fs::remove_dir_all(entry.preview_root);
            return Err(SkillInstallError::SourceChanged);
        }
        let candidate = entry
            .candidates
            .iter()
            .find(|value| value.prepared.id == request.candidate_id)
            .cloned()
            .ok_or(SkillInstallError::CandidateInvalid)?;
        if request.candidate_hash != candidate.prepared.candidate_hash
            || recheck.candidate_hash(&candidate.prepared.relative_path) != request.candidate_hash
        {
            let _ = fs::remove_dir_all(entry.preview_root);
            return Err(SkillInstallError::SourceChanged);
        }

        let slug = safe_skill_name(&candidate.metadata.name)?;
        let user_skills = account.skills_dir.join(USER_SKILLS_DIR);
        fs::create_dir_all(&user_skills)?;
        let transaction_id = uuid::Uuid::new_v4().simple().to_string();
        let transaction_root = account
            .staging_root
            .join(format!("commit-{transaction_id}"));
        fs::create_dir_all(&transaction_root)?;
        let install_stage = transaction_root.join("new");
        let backup = transaction_root.join("backup");
        let destination = user_skills.join(&slug);
        move_candidate_to_stage(&candidate.prepared.path, &install_stage)?;
        let destination_existed = destination.exists();
        if destination_existed {
            if let Err(error) = fs::rename(&destination, &backup) {
                let _ = fs::rename(&install_stage, &candidate.prepared.path);
                let _ = fs::remove_dir_all(&transaction_root);
                return Err(SkillInstallError::Io(error));
            }
        }
        if let Err(error) = fs::rename(&install_stage, &destination) {
            if destination_existed {
                let _ = fs::rename(&backup, &destination);
            }
            let _ = fs::rename(&install_stage, &candidate.prepared.path);
            let _ = fs::remove_dir_all(&transaction_root);
            return Err(SkillInstallError::Io(error));
        }

        let transaction_result = self.reload_and_sync(&account).await;
        let synced_count = match transaction_result {
            Ok(count) => count,
            Err(error) => {
                let rollback_ok = rollback_switch(
                    &destination,
                    &backup,
                    &candidate.prepared.path,
                    destination_existed,
                );
                let restore_result = self.reload_and_sync(&account).await;
                let _ = fs::remove_dir_all(&entry.preview_root);
                let _ = fs::remove_dir_all(&transaction_root);
                if !rollback_ok || restore_result.is_err() {
                    return Err(SkillInstallError::RollbackFailed);
                }
                return Err(error);
            }
        };
        // Sidecar 无法从 user/ 目录判断 Agent 创建和用户上传，来源事实必须
        // 由拥有安装事务的 Host 在 reload 后补写。
        let registry_result =
            set_skill_source(&account.user_root, &candidate.metadata.name, "upload");
        if registry_result.is_err() {
            let rollback_ok = rollback_switch(
                &destination,
                &backup,
                &candidate.prepared.path,
                destination_existed,
            );
            let restore_result = self.reload_and_sync(&account).await;
            let _ = fs::remove_dir_all(&entry.preview_root);
            let _ = fs::remove_dir_all(&transaction_root);
            if !rollback_ok || restore_result.is_err() {
                return Err(SkillInstallError::RollbackFailed);
            }
            return Err(SkillInstallError::RegistrySyncFailed);
        }
        let _ = fs::remove_dir_all(&backup);
        let _ = fs::remove_dir_all(&transaction_root);
        let _ = fs::remove_dir_all(&entry.preview_root);
        self.record_install_carriers(&account, &entry, &candidate, &destination)
            .await;
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: "install".to_string(),
            synced_count,
        });
        tracing::info!(
            code = "SKILL_INSTALL_COMMIT_SUCCEEDED",
            candidate_hash = hash_log_prefix(&candidate.prepared.candidate_hash),
            synced_count,
            "Skill install transaction committed"
        );
        Ok(SkillInstallCommitResult {
            installed: true,
            name: candidate.metadata.name,
            candidate_hash: candidate.prepared.candidate_hash,
            synced_count,
        })
    }
}

mod account;
mod approval;
mod batch;
mod batch_tx;
pub mod bundle;
mod bundle_constants;
mod bundle_manual;
mod bundle_manual_store;
pub(crate) mod bundle_notify;
mod bundle_store;
pub mod carrier;
mod carrier_backfill;
pub mod carrier_constants;
mod locations;
mod preview;
pub mod progress;
mod registry_tx;
mod session;
mod uninstall;
use locations::external_skill_locations;
use registry_tx::commit_uninstall_registry;

#[cfg(test)]
mod anonymous_fetch_tests;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
