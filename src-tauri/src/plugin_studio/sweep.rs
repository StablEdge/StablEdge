//! 崩溃后清扫：进程异常退出时走不到 `stop_preview`，保留 id 的库行、锚点行、预览数据目录
//! 与预览缓存会留在当前账号里。启动、切换账号和每次启动预览前各扫一次。
//!
//! 有活动预览时什么都不做（那些数据正在用）；清扫失败只记日志，不影响调用方。
//! 是否有活动预览必须在取得生命周期锁之后再判断，否则会误删一次正在启动、尚未登记的预览。
//!
//! 只扫传入的那个账号（启动后 / 切换后的当前账号）。切账号时旧账号由
//! [`PluginStudioService::purge_for_account_switch`] 当场清；那一步失败的残留留有
//! `residue_marker` 标记，由该账号下次登录时这里的清扫兜底，全部成功后删标记。

use std::path::Path;

use super::residue_marker::{pending_preview_residue, remove_marker};
use super::service::PluginStudioService;
use super::teardown::purge_account_residue;

/// 独立入口：先取生命周期锁，避免与正在进行的预览启动互删锚点。
pub(crate) async fn sweep_residue(
    service: &PluginStudioService,
    user_root: &Path,
    data_root: &Path,
) {
    let _lifecycle = service.lock_lifecycle().await;
    sweep_locked(service, user_root, data_root).await;
}

/// 调用方已持有生命周期锁（`preview::start` 内部用）。下面的活动预览判断因此与
/// 启动、停止都互斥。
pub(super) async fn sweep_locked(
    service: &PluginStudioService,
    user_root: &Path,
    data_root: &Path,
) {
    if service.has_active_preview().await {
        return;
    }
    if let Some(marker) = pending_preview_residue(user_root) {
        tracing::warn!(
            recorded_at_ms = marker.recorded_at_ms,
            failed_steps = ?marker.failed_steps,
            "plugin_studio.preview_residue_sweep_retry"
        );
    }
    let report = purge_account_residue(user_root, data_root).await;
    if report.is_clean() {
        remove_marker(user_root);
        return;
    }
    // 标记保留（如有），等下一次清扫再兜底。
    let failed_steps = report.step_names();
    let error = report.into_result().err();
    tracing::error!(
        failed_steps = ?failed_steps,
        error = ?error,
        "plugin_studio.preview_sweep_failed"
    );
}
