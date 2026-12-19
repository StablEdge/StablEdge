//! 图形性能判定命令薄入口；逻辑在 [`crate::graphics_capability`]。
//!
//! 判定的是本机硬件与会话环境，不是账号数据，也不写任何东西，因此不带 `AccountScopeToken`。

use crate::commands::error::CommandResult;
use crate::graphics_capability::{self, GraphicsCapability};

/// 本机图形性能结论（进程内只采集一次）。只有 Linux 真正探测；Windows / macOS
/// 直接返回「不适用、不是低性能」。用 async 让首次采集的 sysfs 读取不占主线程。
#[tauri::command]
#[specta::specta]
pub async fn graphics_capability_probe() -> CommandResult<GraphicsCapability> {
    Ok(graphics_capability::current())
}
