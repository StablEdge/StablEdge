//! 退出时静默安装的登记入口（薄入口，闸门在 `crate::update_exit_install`）。
//!
//! 能不能在退出时静默安装由界面判断（策略、放量、「自动更新」开关），而这些判断只在主窗口做：
//! 后台下载只有主窗口跑。所以登记只认主窗口——调用守卫的名单先挡掉插件窗口和网页
//! WebView，这里再挡掉工作区窗口，免得别的窗口拿自己那份不完整的状态把登记改掉。
//!
//! 登记属于本机这次运行，不是账号数据，因此不带 `AccountScopeToken`
//! （见 `scope-token-exemptions.json`）。

use tauri::Window;

use crate::commands::error::CommandResult;
use crate::commands::window_close_policy::is_main;
use crate::plugin::window::guard;
use crate::update_exit_install::GATE;

/// 拒绝时写进错误信息的命令名，和下面的函数名一致。
const COMMAND: &str = "update_exit_install_set";

/// 登记「这一版允许在用户退出时静默安装」；`version` 不传或为空表示解除。
/// 只存在宿主内存里，进程重启后要由界面重新登记。
#[tauri::command]
#[specta::specta]
pub fn update_exit_install_set(window: Window, version: Option<String>) -> CommandResult<()> {
    if !is_main(window.label()) {
        return Err(guard::denied(COMMAND));
    }
    // Linux 不做退出时静默安装：装包要弹系统授权框，用户已经在退出，不该再拦住他。
    // 登记一律当作解除，界面那边也不会送版本号过来。
    #[cfg(target_os = "linux")]
    let version: Option<String> = {
        let _ = version;
        None
    };
    // 不是安装包装的（npm、纯终端 zip）：退出时不静默安装，登记一律当解除。
    let version = version.filter(|_| crate::install_source::allows_in_app_update());
    GATE.set_armed(version.as_deref());
    Ok(())
}
