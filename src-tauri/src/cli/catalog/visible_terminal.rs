//! 可见终端登录（§2.4）：在新的控制台窗口里跑 CLI 自己的登录 / 初始化命令，用户在窗口里亲手完成
//! （选实例、粘贴令牌、浏览器授权）。我们不读也不写这个窗口的输入输出，只等它结束后刷新登录状态。
//!
//! - 环境规则同后台命令（去掉令牌类变量、PATH 换成宿主搜索路径），但**不叠加** `run_env`：
//!   `GLAB_NO_PROMPT` 这类变量会关掉登录需要的交互提示；
//! - 不设 `kill_on_drop`：等待超时只是不再等，不结束用户的窗口；
//! - 宿主是图形程序、没有控制台，标准句柄为空，新控制台自己给子进程配句柄。`tauri dev` 下宿主挂在
//!   开发终端上，子进程的输出可能落到开发终端（只影响开发环境，见报告「待确认」）。
//!
//! 这是本仓库里少数要弹窗口给用户看的启动点，已在 `scripts/host-spawn-no-window-allowlist.json`
//! 整文件登记；非 Windows 平台不加创建标志（domode 只做 Windows）。

use super::exec;
use super::types::CliCatalogEntry;
use std::path::Path;

/// `CreateProcess` 创建标志：给子进程新开一个可见控制台。
#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

/// 起登录窗口，返回子进程句柄（调用方决定等多久）。
pub(super) fn spawn(
    program: &Path,
    args: &[String],
    entry: &CliCatalogEntry,
    path_env: Option<&str>,
) -> std::io::Result<tokio::process::Child> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args);
    exec::apply_env(&mut cmd, entry, path_env, false);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NEW_CONSOLE);
    cmd.spawn()
}
