#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use stabledge_tui_client::app_server::GUI_ARG as APP_SERVER_ARG;

fn main() {
    match std::env::args().nth(1).as_deref() {
        // 版本参数最先认：打印后直接退出，不初始化任何东西（没有显示的 Linux 上原先会照常启动、崩溃退出 101）。
        Some("--version" | "-V") => print_version(),
        // GUI 壳的 stdio 转发器：同样在初始化任何日志、托盘、Tauri 之前分走（stdout 只放协议帧）。
        Some(APP_SERVER_ARG) => std::process::exit(run_app_server()),
        #[cfg(feature = "codegen")]
        Some(CODEGEN_COMMANDS_ARG) => agent_desktop::codegen::export_command_bindings()
            .expect("auth command bindings export should succeed"),
        // 正式包不带生成代码（瘦身 G5）：别落到下面照常起图形版，直接报错退出。
        #[cfg(not(feature = "codegen"))]
        Some(CODEGEN_COMMANDS_ARG) => {
            eprintln!(
                "{CODEGEN_COMMANDS_ARG} 需要带 --features codegen 编译（npm run codegen:commands）"
            );
            std::process::exit(CODEGEN_UNAVAILABLE_EXIT_CODE)
        }
        Some("--codegen-ipc") => agent_desktop::codegen_ipc::export_ipc_constants()
            .expect("IPC constants export should succeed"),
        Some(agent_desktop::SCREEN_CAPTURE_PROBE_ARG) => {
            std::process::exit(agent_desktop::screen_capture_probe_exit_code())
        }
        // 卸载程序清凭据：在建 Tauri 应用之前返回，不起窗口、托盘或 sidecar。
        Some(agent_desktop::uninstall::PURGE_CREDENTIALS_ARG) => {
            std::process::exit(agent_desktop::uninstall::purge_credentials())
        }
        Some(agent_desktop::uninstall::CLEANUP_SANDBOX_GRANTS_ARG) => {
            std::process::exit(agent_desktop::uninstall::cleanup_sandbox_grants())
        }
        // macOS 子进程守望（保护清单 §89）：宿主结束后结束它登记过的辅助子进程。
        #[cfg(target_os = "macos")]
        Some(agent_desktop::CHILD_REAPER_ARG) => {
            std::process::exit(agent_desktop::run_child_reaper())
        }
        // 其余（含终端版自检的 `--tui-self-check <隔离根>`）交给库里分辨。
        _ => {
            // macOS 12 / 13：用 Safari 升级带来的新版 WebKit（保护清单 §41），14+ 不受影响。
            #[cfg(target_os = "macos")]
            agent_desktop::reexec_with_staged_webkit_if_needed();
            #[cfg(target_os = "macos")]
            agent_desktop::enable_child_reaper();
            agent_desktop::run_from_args()
        }
    }
}

const CODEGEN_COMMANDS_ARG: &str = "--codegen-commands";

/// `--app-server`：宿主没在跑时用 `--autostart` 拉起自己（进托盘、不弹主窗口，和开机自启同一条路径）。
/// 这条路径上不得有 `println!`；不是管道时的提示由转发器自己挂到父控制台后写 stderr。
fn run_app_server() -> i32 {
    use stabledge_tui_client::app_server::{self, Launcher, PRINT_SCHEMA_ARG};
    if std::env::args().skip(2).any(|arg| arg == PRINT_SCHEMA_ARG) {
        #[cfg(windows)]
        attach_parent_console();
        return app_server::print_schema();
    }
    let launcher = match std::env::current_exe() {
        Ok(path) => Launcher::Program {
            path,
            args: vec![agent_desktop::AUTOSTART_ARG.into()],
        },
        Err(_) => Launcher::Never,
    };
    app_server::run_stdio(launcher)
}
#[cfg(not(feature = "codegen"))]
const CODEGEN_UNAVAILABLE_EXIT_CODE: i32 = 2;

fn version_line() -> String {
    format!("stabledge {}", env!("CARGO_PKG_VERSION"))
}

fn print_version() {
    use std::io::Write;
    #[cfg(windows)]
    attach_parent_console();
    let _ = writeln!(std::io::stdout(), "{}", version_line());
}

/// 发布版是 GUI 子系统，没有自己的控制台：先挂到启动它的终端上再打印。挂不上（比如双击启动）就什么也不打，
/// 照样退出 0；输出重定向到文件时标准句柄是继承来的，不靠这一步。
#[cfg(windows)]
fn attach_parent_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    // SAFETY: 参数是常量进程号，没有指针；失败只返回 0，这里不关心结果。
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_line_is_program_name_and_package_version() {
        assert_eq!(
            super::version_line(),
            format!("stabledge {}", env!("CARGO_PKG_VERSION"))
        );
    }
}
