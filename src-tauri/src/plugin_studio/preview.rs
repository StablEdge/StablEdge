use ed25519_dalek::SigningKey;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::plugin::pack::{PackArtifact, PluginPackService};
use crate::plugin::package_unpack::extract_verified;
use crate::plugin::registry_preview_anchor::{anchor_preview_at, remove_preview_anchor_at};
use crate::plugin::workspace::{PluginWorkspaceService, PluginWorkspaceSession, PreviewBinding};
use crate::storage::json_store::atomic_write;

use super::confirm_audit::confirm_local_mode;
use super::service::{
    PluginStudioService, StudioPreviewSession, STUDIO_PREVIEW_FAILED, STUDIO_PREVIEW_REQUIRED,
};
use super::teardown::preview_cache_root;

const PREVIEW_PACKAGE: &str = "preview.seplugin";
/// 预览包解到 epoch 目录下的这里；UI 资源与哈希都只认这份解包结果，不回读创作工程。
const PREVIEW_PACKAGE_DIR: &str = "package";
const DEV_INSTALL_DIR: &str = "dev-install";

pub async fn start(
    service: &PluginStudioService,
    user_root: &Path,
    signing_key: &SigningKey,
    workspace_service: &PluginWorkspaceService,
    plugin_ui_port: u16,
    local_mode_workers: &[String],
) -> Result<StudioPreviewSession, String> {
    // 生命周期锁覆盖启动全程：停旧预览 → 清扫残留 → 建新 epoch → 登记。函数内只调 `*_locked`。
    let _lifecycle = service.lock_lifecycle().await;
    let grant = service
        .status()
        .await
        .ok_or_else(|| format!("{STUDIO_PREVIEW_REQUIRED}: Studio grant is required"))?;
    let source_root = service.project_root().await?;
    // 锚点行与保留 id 的数据是单例：先收掉上一次预览，再为这一次写锚点，
    // 否则旧预览的清理会把新锚点一并删掉。
    if let Err(error) = service.stop_preview_locked().await {
        tracing::warn!(error = %error, "plugin_studio.preview_cleanup_failed");
    }
    // 顺带收掉崩溃残留（其他 grant 下的旧 epoch 等）；已持锁，走免锁入口。
    let data_root = workspace_service.preview_data_root();
    super::sweep::sweep_locked(service, user_root, &data_root).await;
    let epoch = uuid::Uuid::new_v4().to_string();
    let epoch_root = preview_cache_root(user_root)
        .join(&grant.grant_id)
        .join(&epoch);
    tokio::fs::create_dir_all(&epoch_root)
        .await
        .map_err(preview_error)?;
    let package_path = epoch_root.join(PREVIEW_PACKAGE);
    let artifact = match PluginPackService.pack(&source_root, &package_path, signing_key) {
        Ok(artifact) => artifact,
        Err(error) => {
            let _ = tokio::fs::remove_dir_all(&epoch_root).await;
            return Err(format!(
                "{STUDIO_PREVIEW_FAILED}: {}: {error}",
                error.protocol_code()
            ));
        }
    };
    let opened = open_epoch(
        &artifact,
        user_root,
        &epoch_root,
        workspace_service,
        plugin_ui_port,
    );
    let (binding, workspace_session) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            discard_epoch(user_root, &epoch_root).await;
            return Err(error);
        }
    };
    // 登记建好、会话已开，先按名单授予再登记到服务：之后界面与 Worker 都按这份授予判定。
    let workspace_id = workspace_session
        .as_ref()
        .map(|opened| opened.workspace_id.as_str());
    let granted_capabilities = super::preview_grants::grant_preview(&binding, workspace_id);
    // 用户这次勾选的本电脑模式只进本次登记；实际打包的 manifest 里没有或不是本电脑模式的 id 忽略。
    // 先写确认审计、写成才打开，见 `confirm_audit.rs`。
    let started_at = chrono::Utc::now().timestamp_millis();
    confirm_local_mode(&binding, &epoch, local_mode_workers, started_at);
    let session = StudioPreviewSession {
        epoch,
        grant_id: grant.grant_id,
        plugin_id: artifact.manifest.plugin_id,
        version: artifact.manifest.version,
        package_path: package_path.to_string_lossy().into_owned(),
        epoch_root: epoch_root.to_string_lossy().into_owned(),
        started_at,
        dev_installed: false,
        dev_install_path: None,
        workspace_session,
        granted_capabilities: Some(granted_capabilities),
        i18n: artifact.manifest.i18n,
    };
    service.set_preview(session.clone(), binding).await;
    Ok(session)
}

/// 解包并核对 → 写锚点行 → 建登记 → 开预览会话。任一步失败都由调用方统一回收。
/// 预览工程的清单只进登记（宿主内存），锚点行写的是不含声明的最小清单。
fn open_epoch(
    artifact: &PackArtifact,
    user_root: &Path,
    epoch_root: &Path,
    workspace_service: &PluginWorkspaceService,
    plugin_ui_port: u16,
) -> Result<(Arc<PreviewBinding>, Option<PluginWorkspaceSession>), String> {
    let package_root = epoch_root.join(PREVIEW_PACKAGE_DIR);
    extract_verified(&artifact.bytes, &artifact.manifest, &package_root).map_err(preview_error)?;
    anchor_preview_at(user_root).map_err(preview_error)?;
    let binding = Arc::new(PreviewBinding::new(
        artifact.manifest.clone(),
        package_root.clone(),
        user_root.to_path_buf(),
        workspace_service.preview_data_root(),
    ));
    if !artifact.manifest.has_capability("ui.workspace") {
        return Ok((binding, None));
    }
    let session = workspace_service
        .open_preview(
            &artifact.manifest,
            package_root,
            binding.clone(),
            plugin_ui_port,
        )
        .map_err(preview_error)?;
    Ok((binding, Some(session)))
}

/// 启动中途失败：收回刚写的锚点行与整个 epoch 目录。上一次预览已在 `start` 开头收掉，
/// 这里删的锚点只可能是本次写下的。
async fn discard_epoch(user_root: &Path, epoch_root: &Path) {
    if let Err(error) = remove_preview_anchor_at(user_root) {
        tracing::warn!(error = %error, "plugin_studio.preview_anchor_cleanup_failed");
    }
    let _ = tokio::fs::remove_dir_all(epoch_root).await;
}

pub async fn install_dev(service: &PluginStudioService) -> Result<StudioPreviewSession, String> {
    // 往当前 epoch 里写文件；持锁避免与停止清理并发，在已删的 epoch 下重建出残留目录。
    let _lifecycle = service.lock_lifecycle().await;
    let session = service
        .preview_status()
        .await
        .ok_or_else(|| format!("{STUDIO_PREVIEW_REQUIRED}: no active preview"))?;
    let package = PathBuf::from(&session.package_path);
    if !package.is_file() {
        return Err(format!(
            "{STUDIO_PREVIEW_FAILED}: preview package is missing"
        ));
    }
    let install_root = PathBuf::from(&session.epoch_root).join(DEV_INSTALL_DIR);
    tokio::fs::create_dir_all(&install_root)
        .await
        .map_err(preview_error)?;
    let installed_package = install_root.join(PREVIEW_PACKAGE);
    tokio::fs::copy(&package, &installed_package)
        .await
        .map_err(preview_error)?;
    let marker = serde_json::to_vec_pretty(&json!({
        "schema_version": 1,
        "source": "plugin_studio_preview",
        "plugin_id": session.plugin_id,
        "version": session.version,
        "epoch": session.epoch,
        "installed_at": chrono::Utc::now().timestamp_millis()
    }))
    .map_err(preview_error)?;
    atomic_write(&install_root.join("install.json"), &marker).map_err(preview_error)?;
    service.mark_dev_installed(&install_root).await
}

fn preview_error(error: impl std::fmt::Display) -> String {
    format!("{STUDIO_PREVIEW_FAILED}: {error}")
}
