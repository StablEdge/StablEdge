//! 宿主退出收尾（方案 C 第 2 步）：图形版 `RunEvent::Exit` 与纯终端宿主（`host::headless`）
//! 共用这一串，顺序就是原 `app_lifecycle::run_events` 里的顺序，不得调整：
//!
//! 1. 先落退出原因并删除会话标记（后续清理若卡死被强杀，仍算正常退出）、删桥文件、换回壁纸
//!    （只有专注屏）、停推送；
//! 2. `AppState` 在时：停听写（只有听写特性）→ 结束常驻终端（有上限）→ 停 MCP → 关 agent 浏览器
//!    （只有图形版）→ 停插件 → 停全局 Worker → 广播取消在途流 → 等 sidecar 生命周期锁（有上限）
//!    → 停 sidecar；
//! 3. 关掉池里的 user.db 连接，最后跑退出时安装更新（只有图形版）。
//!
//! 另有 [`request`]：桥的 `host.shutdown` 经进程内总线通知纯终端宿主开始退出。

use super::constants::HOST_SHUTDOWN_REQUESTED;
use super::events::{EmitTarget, HostEmitError};
use crate::state::AppState;
use std::time::Duration;

/// 等 sidecar 生命周期锁的上限。
const EXIT_LIFECYCLE_LOCK_TIMEOUT_SECS: u64 = 2;
/// 退出时结束常驻终端的上限：注册表锁被占着时不拖住退出（Windows 仍有宿主 Job 兜底）。
const EXIT_TERMINAL_KILL_TIMEOUT_SECS: u64 = 2;

/// 请求纯终端宿主体面退出：在进程内总线上发 [`HOST_SHUTDOWN_REQUESTED`]（`EmitTarget::Bridge`，
/// 不进任何 webview），由 `host::headless` 的退出等待接住。角色判断在调用方（桥）。
pub(crate) fn request() -> Result<(), HostEmitError> {
    let host = super::context().map_err(HostEmitError::Emit)?;
    host.events().emit(
        EmitTarget::Bridge,
        HOST_SHUTDOWN_REQUESTED,
        serde_json::Value::Null,
    )
}

/// 进程退出前调一次；`state` 是 `None`（`AppState` 没初始化成功）时只做与它无关的几步。
pub(crate) fn run_exit_cleanup(state: Option<&AppState>) {
    tracing::info!("Application exiting, stopping sidecar...");
    // 先落退出原因并删除会话标记：后续清理若卡死被强杀，仍算用户发起的正常退出。
    crate::crash::record_session_end();
    // 终端桥的桥文件（端口、口令）：本进程写的那份才删，别的宿主写的不动。
    crate::tui_bridge::remove_bridge_file();
    #[cfg(feature = "focus-screen")]
    crate::focus::wallpaper::restore_now();
    // 专注里系统弹框选的画面流（Linux portal）：结束会话、停掉 PipeWire 线程。
    #[cfg(all(target_os = "linux", feature = "focus-screen"))]
    crate::focus::capture::linux::portal::close_all();
    crate::team_sync::push_stop();
    if let Some(state) = state {
        stop_background(state);
    }
    // 关掉池里的 user.db 连接：关闭时落 WAL checkpoint，退出后安装器检测、恢复看到的是完整库。
    crate::storage::db::user_db_pool::evict_all();
    // 放在最后：子进程都收完了，安装目录里的文件才不会被占着。条件不满足时什么都不做。
    // 只有图形版：纯终端不走应用内更新，闸门唯一的登记入口是图形版命令。
    #[cfg(feature = "gui")]
    crate::update_exit_install::GATE.run_on_exit(crate::crash::exit_intent());
}

fn stop_background(state: &AppState) {
    // 先停听写并释放麦克风（有上限的短等待），再收后台进程。
    #[cfg(feature = "dictation")]
    state.voice_input.shutdown_audio();
    crate::runtime::block_on(async {
        // 常驻终端连同它们派生的进程整树结束（两种 owner 都是）；Windows 上宿主 Job
        // 关闭也会带走它们，但 macOS 没有宿主 Job，这里是唯一的收尾。
        let terminal_timeout = Duration::from_secs(EXIT_TERMINAL_KILL_TIMEOUT_SECS);
        if tokio::time::timeout(terminal_timeout, state.terminal.kill_all())
            .await
            .is_err()
        {
            tracing::warn!("Timed out ending terminal sessions during exit");
        }
        // MCP 子进程挂在 Job 上，先优雅关闭再 drop Job，避免留孤儿。
        state.mcp.stop_all().await;
        // Edge 实例不是 sidecar，不在上面那套清理里；不显式关掉就会留孤儿。
        // 用退出专用的那个：Linux 上用户看得见的专用 Chrome 限时关，不让退出卡在它身上。
        crate::agent_browser::shutdown_all_on_exit(&state.agent_browser).await;
        state.plugin_manager.stop_all().await;
        state.global_worker.stop_all().await;
        // 退出时广播取消全部在途流（多流并行：逐条 send abort）。
        for slot in state.stream_abort.write().await.cancel_all() {
            let _ = slot.tx.send(true);
        }
        let _guard = match tokio::time::timeout(
            Duration::from_secs(EXIT_LIFECYCLE_LOCK_TIMEOUT_SECS),
            state.sidecar_lifecycle_lock.lock(),
        )
        .await
        {
            Ok(guard) => Some(guard),
            Err(_) => {
                tracing::warn!("Timed out waiting for sidecar lifecycle lock during exit");
                None
            }
        };
        if let Some(mut m) = state.sidecar_manager.write().await.take() {
            m.stop().await;
        }
    });
}
