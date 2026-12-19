//! 沙箱状态查询命令薄入口；逻辑在 [`crate::security::sandbox`]。
//!
//! 查的是本机系统的能力，不是账号数据，也不写任何东西，因此不带 `AccountScopeToken`。

use crate::commands::error::CommandResult;
use crate::security::sandbox::status::SandboxStatus;

/// Skill 脚本沙箱在这台机器上的状态，给设置页和诊断用。只有 Linux 真的去查，而且每次调用都
/// 重新探测一遍（用户按提示修好系统后回来看到的是当下的结果）；Windows / macOS 直接返回
/// 「不适用」（`system` 为 `not_applicable`）。报告不是开关：功能能不能跑只由执行路径决定。
#[tauri::command]
#[specta::specta]
pub async fn sandbox_status_query() -> CommandResult<SandboxStatus> {
    Ok(crate::security::sandbox::status_query().await)
}
