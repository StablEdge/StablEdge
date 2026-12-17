use serde::Serialize;
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, MutexGuard, RwLock};

use super::generated_contract::{StudioGrant, SCHEMA_VERSION};
use super::teardown::{TeardownReport, TeardownStep};
use crate::plugin::manifest::PluginI18n;
use crate::plugin::workspace::{PluginWorkspaceSession, PreviewBinding};

pub const STUDIO_DISABLED: &str = "STUDIO_DISABLED";
pub const STUDIO_GRANT_REQUIRED: &str = "STUDIO_GRANT_REQUIRED";
pub const STUDIO_MANIFEST_INVALID: &str = "STUDIO_MANIFEST_INVALID";
pub const STUDIO_IO_ERROR: &str = "STUDIO_IO_ERROR";
pub const STUDIO_PREVIEW_REQUIRED: &str = "STUDIO_PREVIEW_REQUIRED";
pub const STUDIO_PREVIEW_FAILED: &str = "STUDIO_PREVIEW_FAILED";
/// 切账号清理等生命周期锁的 warn 阈值：切账号是用户在等的操作，等锁超过这个时长
/// 说明有预览启动或清扫占着锁。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) const ACCOUNT_SWITCH_LOCK_WAIT_WARN: Duration = Duration::from_secs(2);

/// 切账号等锁是否慢到要记 warn：严格大于阈值才算，刚好等于阈值仍记 info。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn lock_wait_exceeds_threshold(waited: Duration) -> bool {
    waited > ACCOUNT_SWITCH_LOCK_WAIT_WARN
}

/// 每次切账号清理都记一条等锁时长；超过阈值用 warn，否则 info。
#[cfg_attr(feature = "me", allow(dead_code))]
fn log_account_switch_lock_wait(waited: Duration) {
    let wait_ms = u64::try_from(waited.as_millis()).unwrap_or(u64::MAX);
    if lock_wait_exceeds_threshold(waited) {
        tracing::warn!(wait_ms, "plugin_studio.account_switch_lock_wait");
    } else {
        tracing::info!(wait_ms, "plugin_studio.account_switch_lock_wait");
    }
}

/// 切账号清理的结果。只有预览仍活动（内存登记或会话没摘掉）才该让切换失败；
/// 库行、锚点、数据目录、缓存的清理失败只记日志，残留由该账号下次登录时的清扫兜底。
#[derive(Debug)]
#[cfg_attr(feature = "me", allow(dead_code))]
pub struct AccountSwitchPurge {
    /// 返回前内存里已没有活动预览。
    pub preview_stopped: bool,
    /// 各清理步骤的第一个错误；其余步骤照做。
    pub residue_error: Option<String>,
    /// 失败步骤的固定名（见 `teardown::TeardownStep`），供日志字段使用，不含路径。
    pub failed_steps: Vec<&'static str>,
}

impl AccountSwitchPurge {
    /// 预览仍活动时交给切换流程的错误；已停返回 `None`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn active_preview_error(&self) -> Option<String> {
        (!self.preview_stopped)
            .then(|| format!("{STUDIO_PREVIEW_FAILED}: preview still active after purge"))
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct StudioPreviewSession {
    pub epoch: String,
    pub grant_id: String,
    pub plugin_id: String,
    pub version: String,
    pub package_path: String,
    pub epoch_root: String,
    pub started_at: i64,
    pub dev_installed: bool,
    pub dev_install_path: Option<String>,
    pub workspace_session: Option<PluginWorkspaceSession>,
    /// 已授予预览界面的能力（含 `ui.workspace`），供前端握手时告诉插件；宿主仍逐次按登记判定。
    /// 启动预览时总会写入（没有界面会话时为空列表）；可选只为不破坏前端旧的类型用法。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub granted_capabilities: Option<Vec<String>>,
    /// 预览包 manifest 的多语言声明，前端据此挑语言再取词表；没声明时不出现。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub i18n: Option<PluginI18n>,
}

#[derive(Default)]
pub struct PluginStudioService {
    grant: RwLock<Option<StudioGrant>>,
    preview: RwLock<Option<StudioPreviewSession>>,
    /// 当前预览的宿主内存登记；与 `preview` 同生同灭，不进前端契约。
    binding: RwLock<Option<Arc<PreviewBinding>>>,
    /// 预览生命周期锁，串行化启动预览（全程）、停止清理与崩溃清扫：三者都动同一行锚点、
    /// 同一个数据目录和缓存根。对外入口自己取锁；`*_locked` 只给已持锁的 `start` 用。
    /// 只在异步上下文里持有，持锁期间不会反过来去取它（见各 `*_locked` 的调用链）。
    lifecycle: Mutex<()>,
}

impl PluginStudioService {
    pub async fn open(&self, canonical_root: PathBuf) -> StudioGrant {
        self.clear_preview().await;
        let grant = StudioGrant {
            schema_version: SCHEMA_VERSION,
            grant_id: uuid::Uuid::new_v4().to_string(),
            project_root: canonical_root.to_string_lossy().to_string(),
            granted_at: chrono::Utc::now().timestamp_millis(),
        };
        *self.grant.write().await = Some(grant.clone());
        grant
    }

    pub async fn status(&self) -> Option<StudioGrant> {
        self.grant.read().await.clone()
    }

    pub async fn revoke(&self) -> bool {
        self.clear_preview().await;
        self.grant.write().await.take().is_some()
    }

    pub async fn preview_status(&self) -> Option<StudioPreviewSession> {
        self.preview.read().await.clone()
    }

    /// 登记新预览，顺带收掉旧的。调用方须已持有生命周期锁（`preview::start`）。
    pub(super) async fn set_preview(
        &self,
        session: StudioPreviewSession,
        binding: Arc<PreviewBinding>,
    ) {
        self.clear_preview_locked().await;
        *self.preview.write().await = Some(session);
        *self.binding.write().await = Some(binding);
    }

    /// 收掉当前预览。取生命周期锁，正在进行的启动或清扫结束后才开始清理。
    pub async fn stop_preview(&self) -> Result<bool, String> {
        let _lifecycle = self.lock_lifecycle().await;
        self.stop_preview_locked().await
    }

    /// 切账号前当场清掉旧账号的预览数据。全程持生命周期锁：先停活动预览，再不论有无活动预览，
    /// 都按传入的旧账号目录把保留 id 的库行、锚点、数据目录和预览缓存根清一遍。
    /// 两段都照做；「预览是否已停」按返回前的内存状态判定，与清理错误分开报。
    /// 整账号那一段还有失败就在旧账号目录下写残留标记，清干净则删掉旧标记；
    /// 只有停止那一段失败时，紧接着的整账号清理已把同一批数据清掉，不留标记。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn purge_for_account_switch(
        &self,
        user_root: &Path,
        data_root: &Path,
    ) -> AccountSwitchPurge {
        let wait_started = Instant::now();
        let _lifecycle = self.lock_lifecycle().await;
        log_account_switch_lock_wait(wait_started.elapsed());
        let (_, mut report) = self.take_and_teardown_locked().await;
        let residue = super::teardown::purge_account_residue(user_root, data_root).await;
        super::residue_marker::sync_after_switch(user_root, &residue);
        report.merge(residue);
        AccountSwitchPurge {
            preview_stopped: !self.has_active_preview().await,
            failed_steps: report.step_names(),
            residue_error: report.into_result().err(),
        }
    }

    /// 先作废登记（持有它的会话立即失去能力），再统一清理保留 id 的库行、锚点行、
    /// 数据目录与 epoch 缓存。清理用登记里定死的账号目录，账号切换后也不会删错地方。
    /// 调用方须已持有生命周期锁。
    pub(super) async fn stop_preview_locked(&self) -> Result<bool, String> {
        let (stopped, report) = self.take_and_teardown_locked().await;
        report.into_result().map(|()| stopped)
    }

    /// [`Self::stop_preview_locked`] 的逐步版本：返回是否有预览被摘掉，以及每步的清理结果。
    async fn take_and_teardown_locked(&self) -> (bool, TeardownReport) {
        let binding = self.binding.write().await.take();
        let session = self.preview.write().await.take();
        let epoch_root = session
            .as_ref()
            .map(|session| PathBuf::from(&session.epoch_root));
        let mut report = TeardownReport::default();
        let Some(binding) = binding else {
            let Some(root) = epoch_root else {
                return (false, report);
            };
            if root.exists() {
                let removed = tokio::fs::remove_dir_all(&root)
                    .await
                    .map_err(super::teardown::teardown_error);
                report.record(TeardownStep::EpochCache, removed);
            }
            return (true, report);
        };
        binding.revoke();
        report.merge(super::teardown::teardown_report(
            binding.user_root(),
            binding.data_root(),
            epoch_root.as_deref(),
        ));
        (true, report)
    }

    pub(super) async fn lock_lifecycle(&self) -> MutexGuard<'_, ()> {
        self.lifecycle.lock().await
    }

    pub(super) async fn has_active_preview(&self) -> bool {
        self.preview.read().await.is_some() || self.binding.read().await.is_some()
    }

    pub async fn mark_dev_installed(&self, path: &Path) -> Result<StudioPreviewSession, String> {
        let mut guard = self.preview.write().await;
        let session = guard
            .as_mut()
            .ok_or_else(|| format!("{STUDIO_PREVIEW_REQUIRED}: no active preview"))?;
        session.dev_installed = true;
        session.dev_install_path = Some(path.to_string_lossy().into_owned());
        Ok(session.clone())
    }

    pub async fn project_root(&self) -> Result<PathBuf, String> {
        let grant = self
            .grant
            .read()
            .await
            .clone()
            .ok_or_else(|| format!("{STUDIO_GRANT_REQUIRED}: no active Studio session"))?;
        std::fs::canonicalize(&grant.project_root)
            .map_err(|error| format!("{STUDIO_GRANT_REQUIRED}: {error}"))
    }

    /// `open` / `revoke` 用：它们不在 `start` 里，要自己取锁。
    async fn clear_preview(&self) {
        let _lifecycle = self.lock_lifecycle().await;
        self.clear_preview_locked().await;
    }

    async fn clear_preview_locked(&self) {
        if let Err(error) = self.stop_preview_locked().await {
            tracing::warn!(error = %error, "plugin_studio.preview_cleanup_failed");
        }
    }
}
