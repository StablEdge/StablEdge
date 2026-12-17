//! P5 diagnostics commands: startup failure probe, storage upgrade progress,
//! last exit reason, local log bundle export and the startup failure page's
//! self-help actions (open data dir, reset UI preferences only).

use crate::commands::error::CommandResult;
use crate::observability::{self, StartupFailure};

/// **P5 评审深修**：startup failure 探测命令。
///
/// 关键约束：本命令**故意不依赖 `AppState`**——`AppState::initialize` 失败时
/// 依赖 state 的命令会因 `State<AppState>` 缺失而抛 Tauri 内置错误，那种情况
/// 下前端永远拿不到结构化失败信息。本命令只读取 `observability` 的进程级
/// `OnceLock`，AppState 是否注册都能返回。
///
/// 返回 `None` 表示启动正常；返回 `Some(StartupFailure)` 时前端必须切换到
/// 失败页并停止后续依赖 AppState 的初始化（包括 sidecar lifecycle 订阅）。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_startup_failure_get() -> CommandResult<Option<StartupFailure>> {
    Ok(observability::startup_failure_snapshot())
}

/// 启动期数据升级进度。同样不依赖 `AppState`：升级期间 state 还没注册。
///
/// 返回 `None` 表示没有进行中的升级（含升级已完成、`AppState` 已就绪）；前端在此之前
/// 只显示升级页，不发起任何依赖 AppState 的调用。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_storage_upgrade_get(
) -> CommandResult<Option<crate::storage::db::upgrade_progress::StorageUpgradeProgress>> {
    Ok(crate::storage::db::upgrade_progress::snapshot())
}

/// 上次会话怎么结束（设置 › 诊断「上次异常退出」）。启动时已判定并缓存，不依赖 `AppState`。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_last_exit_get() -> CommandResult<crate::crash::LastExitStatus> {
    Ok(crate::crash::last_exit_status())
}

/// 工作区窗口前端心跳（约 30 秒一次）：记内存、长任务、每路流事件速率；宿主据此判定渲染卡死，
/// 见 `app_lifecycle::renderer_heartbeat`。非工作区窗口发来的忽略。始终返回 `Ok`，不依赖 `AppState`。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_renderer_heartbeat(
    webview: tauri::Webview,
    sample: crate::app_lifecycle::renderer_heartbeat::RendererHeartbeat,
) -> CommandResult<()> {
    crate::app_lifecycle::renderer_heartbeat::record_beat(webview.label(), sample);
    Ok(())
}

/// 打包日志：宿主弹保存对话框，把脱敏、限量后的日志写成本地 zip（不联网、不上传）。
/// 用户取消返回 `None`。不依赖 `AppState`：启动失败页也要能打包。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_log_bundle_export(
    app: tauri::AppHandle,
) -> CommandResult<Option<crate::diag::bundle::LogBundleResult>> {
    crate::diag::export::export_with_dialog(app).await
}

/// 启动失败页「打开数据目录」：用系统文件管理器打开 `<config_dir>`（与 setup 初始化
/// `AppState` 同一来源，见 `diag::startup_recovery::data_dir`）。不收前端路径，只打开、不写入；
/// 不依赖 `AppState`。失败报 `DIAGNOSTICS_DATA_DIR_OPEN_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_data_dir_open() -> CommandResult<()> {
    crate::diag::startup_recovery::open_data_dir()
}

/// 启动失败页「只重置界面偏好」：仅当本次启动失败码是 `UI_PREF_SCHEMA_MIGRATION_FAILED` 时，
/// 把宿主记下的 `ui_prefs.db`（连同 `-wal` / `-shm`）改名为 `ui_prefs.db.bak-<时间戳>`，不删文件；
/// 重启由前端调 `app_relaunch`。不依赖 `AppState`。拒绝报 `DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED`，
/// 改名失败报 `DIAGNOSTICS_UI_PREFS_RESET_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn diagnostics_ui_prefs_reset(
) -> CommandResult<crate::diag::startup_recovery::UiPrefsResetResult> {
    let result = crate::diag::startup_recovery::reset_ui_prefs();
    match &result {
        Ok(done) => tracing::info!(
            target: "stabledge::diagnostics",
            backup = %done.backup_path,
            "ui prefs database renamed for reset"
        ),
        Err(error) => tracing::warn!(
            target: "stabledge::diagnostics",
            code = %error.code,
            message = %error.message,
            "ui prefs reset rejected or failed"
        ),
    }
    result
}
