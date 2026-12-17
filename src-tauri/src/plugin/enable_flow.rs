//! 启用一个插件的完整流程，Tauri 命令与 Security Gateway 共用。
//!
//! 抽出来是因为它有两个入口：桌面端用户在能力中心点「启用」，以及远端 agent 替聊天对面的
//! 人开插件。这条链路一共动五处状态（注册表状态、插件进程、Worker、Skill 开关、sidecar 的
//! Skill 视图），中途任何一步失败都要把前面几步退回去——同一套回滚逻辑写两遍迟早会漂。
//!
//! 这里刻意不接 `AppState`：Gateway 只拿得到它需要的那几个 `Arc`，把整个 `AppState` 递进来
//! 会让这个模块可以碰到它不该碰的东西。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::commands::error::SerializableError;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manager::PluginManager;
use crate::plugin::protocol::{ErrorTier, RpcError};
use crate::plugin::registry::{PluginRecord, PluginRegistry, STATUS_UNINSTALLED};
use crate::plugin_worker::grant_suspension;
use crate::plugin_worker::HostWorkerBroker;

const REGISTRY_FAILED: &str = "PLUGIN_REGISTRY_FAILED";

/// 启用流程要动的那几处状态的句柄。
pub struct EnableDeps<'a> {
    pub plugin_manager: &'a Arc<PluginManager>,
    pub worker_broker: &'a Arc<HostWorkerBroker>,
    pub user_root: &'a Path,
    /// sidecar 的运行期端口；`None` 表示 sidecar 还没起来，此时没有 Skill 视图需要同步。
    pub sidecar_generation: Option<u64>,
}

impl EnableDeps<'_> {
    fn skills_dir(&self) -> PathBuf {
        self.user_root.join(crate::state::paths::SKILLS)
    }
}

pub fn rpc_error(error: RpcError) -> SerializableError {
    if error.retryable || matches!(error.tier, ErrorTier::Transient) {
        SerializableError::retryable(&error.code, &error.message)
    } else {
        SerializableError::new(&error.code, &error.message)
    }
}

pub fn registry_error(error: rusqlite::Error) -> SerializableError {
    use crate::plugin::registry_log::{log_registry_error, ops, UNKNOWN_PLUGIN_ID};
    log_registry_error(ops::REGISTRY, UNKNOWN_PLUGIN_ID, &error);
    SerializableError::retryable(REGISTRY_FAILED, "plugin registry operation failed")
}

pub fn not_found() -> SerializableError {
    SerializableError::new("PLUGIN_NOT_FOUND", "插件不存在")
}

/// 可以走启用流程的注册表行。工作室预览的保留 id 与卸载墓碑都不是已安装的插件，
/// 按「不存在」拒绝，而不是把它们改成 `enabling`；保留 id 连注册表都不读。
fn enableable_record(
    registry: &PluginRegistry,
    plugin_id: &str,
) -> Result<PluginRecord, SerializableError> {
    if plugin_id == STUDIO_PREVIEW_PLUGIN_ID {
        return Err(not_found());
    }
    registry
        .get(plugin_id)
        .map_err(registry_error)?
        .filter(|record| record.status != STATUS_UNINSTALLED)
        .ok_or_else(not_found)
}

/// 启用插件；失败时内部已把动过的状态退回原样。
pub async fn enable(deps: EnableDeps<'_>, plugin_id: &str) -> Result<(), SerializableError> {
    let record = enableable_record(deps.plugin_manager.registry(), plugin_id)?;
    let version = record.manifest.version.clone();

    crate::plugin_worker::resolver::required_services_ready(deps.user_root, plugin_id, &version)
        .map_err(|error| SerializableError::new("PLUGIN_DEPENDENCY_BLOCKED", error))?;
    // 停用时暂停的授权要在拉起 Worker 之前恢复：trusted Worker 启动时就按授权判定执行策略。
    grant_suspension::resume_plugin_grants(deps.user_root, &record.manifest).map_err(|error| {
        SerializableError::retryable(grant_suspension::PLUGIN_WORKER_GRANT_RESUME_FAILED, error)
    })?;
    let result = start_enabled(&deps, plugin_id, &version).await;
    if result.is_err() {
        // 没启用成功就回到停用时的样子：授权重新暂停。
        let _ = grant_suspension::suspend_plugin_grants(deps.user_root, plugin_id);
    }
    result
}

/// 授权恢复之后的启用步骤：注册表状态、插件进程、Worker、Skill 开关、sidecar 的 Skill 视图。
async fn start_enabled(
    deps: &EnableDeps<'_>,
    plugin_id: &str,
    version: &str,
) -> Result<(), SerializableError> {
    deps.plugin_manager
        .registry()
        .set_status(plugin_id, "enabling")
        .map_err(registry_error)?;

    if let Err(error) = deps.plugin_manager.start(plugin_id).await {
        set_status_quietly(deps, plugin_id, "failed");
        return Err(rpc_error(error));
    }
    if let Err(error) = deps
        .worker_broker
        .start_on_startup(plugin_id, version)
        .await
    {
        stop_plugin_quietly(deps, plugin_id).await;
        set_status_quietly(deps, plugin_id, "failed");
        return Err(SerializableError::retryable(
            "PLUGIN_WORKER_START_FAILED",
            error,
        ));
    }
    if let Err(error) = crate::plugin::skill::set_enabled(&deps.skills_dir(), plugin_id, true) {
        rollback(deps, plugin_id, version, false).await;
        return Err(SerializableError::retryable(
            "PLUGIN_SKILL_LIFECYCLE_FAILED",
            error.to_string(),
        ));
    }
    if let Err(error) = sync_skills(deps).await {
        rollback(deps, plugin_id, version, true).await;
        let _ = sync_skills(deps).await;
        return Err(SerializableError::retryable(
            "PLUGIN_SKILL_LIFECYCLE_FAILED",
            error,
        ));
    }
    deps.plugin_manager
        .registry()
        .set_status(plugin_id, "enabled")
        .map_err(registry_error)?;
    Ok(())
}

/// 让 sidecar 重新认识 Skill 目录。端口还没有就说明 sidecar 没起来，没有东西需要同步。
pub async fn sync_skills(deps: &EnableDeps<'_>) -> Result<(), String> {
    let Some(generation) = deps.sidecar_generation else {
        return Ok(());
    };
    crate::commands::skills::sidecar_pull::reload_sidecar_skills(generation).await?;
    crate::commands::skills::sidecar_pull::pull_sidecar_skills_to_db_strict(
        generation,
        deps.user_root,
    )
    .await
    .map(|_| ())
}

/// 退回到「未启用」。每一步都吞错：这里已经在处理另一个失败了，回滚再失败也没有更好的去处，
/// 但后面几步仍然必须尝试，否则会留下一个半启用的插件。
async fn rollback(deps: &EnableDeps<'_>, plugin_id: &str, version: &str, skill_on: bool) {
    if skill_on {
        let _ = crate::plugin::skill::set_enabled(&deps.skills_dir(), plugin_id, false);
    }
    let _ = deps.worker_broker.stop_plugin(plugin_id, version).await;
    stop_plugin_quietly(deps, plugin_id).await;
    set_status_quietly(deps, plugin_id, "disabled");
}

fn set_status_quietly(deps: &EnableDeps<'_>, plugin_id: &str, status: &str) {
    let _ = deps.plugin_manager.registry().set_status(plugin_id, status);
}

async fn stop_plugin_quietly(deps: &EnableDeps<'_>, plugin_id: &str) {
    let _ = deps.plugin_manager.stop(plugin_id).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::registry::{STATUS_DISABLED, STATUS_ENABLED};
    use crate::plugin::registry_preview_anchor::{anchor_preview_at, preview_anchor_manifest};

    const FORMAL_ID: &str = "com.example.enable-flow";
    const NOT_FOUND_CODE: &str = "PLUGIN_NOT_FOUND";

    fn formal(registry: &PluginRegistry, status: &str) {
        let mut manifest = preview_anchor_manifest();
        manifest.plugin_id = FORMAL_ID.to_owned();
        registry
            .upsert(&manifest, "local", status, "hash", &[])
            .expect("formal row");
    }

    fn status_of(registry: &PluginRegistry, plugin_id: &str) -> String {
        registry.get(plugin_id).expect("get").expect("row").status
    }

    #[test]
    fn reserved_preview_id_is_not_enableable_and_keeps_its_status() {
        let root = tempfile::tempdir().expect("user root");
        let registry = PluginRegistry::new(root.path().to_path_buf());
        anchor_preview_at(root.path()).expect("anchor");
        let error = enableable_record(&registry, STUDIO_PREVIEW_PLUGIN_ID).expect_err("reserved");
        assert_eq!(error.code, NOT_FOUND_CODE);
        assert_eq!(
            status_of(&registry, STUDIO_PREVIEW_PLUGIN_ID),
            STATUS_UNINSTALLED
        );
    }

    #[test]
    fn uninstalled_formal_row_is_not_enableable_and_keeps_its_status() {
        let root = tempfile::tempdir().expect("user root");
        let registry = PluginRegistry::new(root.path().to_path_buf());
        formal(&registry, STATUS_ENABLED);
        registry.tombstone(FORMAL_ID).expect("tombstone");
        let error = enableable_record(&registry, FORMAL_ID).expect_err("tombstone");
        assert_eq!(error.code, NOT_FOUND_CODE);
        assert_eq!(status_of(&registry, FORMAL_ID), STATUS_UNINSTALLED);
    }

    #[test]
    fn installed_formal_row_stays_enableable() {
        let root = tempfile::tempdir().expect("user root");
        let registry = PluginRegistry::new(root.path().to_path_buf());
        formal(&registry, STATUS_DISABLED);
        let record = enableable_record(&registry, FORMAL_ID).expect("installed");
        assert_eq!(record.plugin_id, FORMAL_ID);
        let missing = enableable_record(&registry, "com.example.missing").expect_err("missing");
        assert_eq!(missing.code, NOT_FOUND_CODE);
    }
}
