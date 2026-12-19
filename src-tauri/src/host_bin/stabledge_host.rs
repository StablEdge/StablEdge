//! `stabledge-host`：StablEdge 纯终端宿主（方案 C 第 2 步）。
//!
//! 分发时用 `cargo build --release --no-default-features --bin stabledge-host` 编：不链接 tauri /
//! WebView / 音频库，和 `stabledge-tui` 放进同一个纯终端包。宿主逻辑全在库里
//! （`agent_desktop::run_stabledge_host`），这里只认 `--version` 与 `--unregister`（撤掉宿主登记的
//! 系统通知身份与开机自启项后退出；安装包卸载时 NSIS 自己删同样的项，便携 / 手动卸载时用它）；
//! `--log-bundle [dir]`（只读打一个日志包就退出，不起宿主）由库里的 `diag::cli` 在宿主启动最前面
//! 处理。
//!
//! 保持控制台子系统（不加 `windows_subsystem = "windows"`）：由终端拉起、Ctrl+C 要能停它。

/// 版本号取宿主 crate 的（与安装包同一个）。
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
/// 撤掉通知登记（Windows 的 AUMID 注册表项与开始菜单快捷方式）后退出。
const UNREGISTER_FLAG: &str = "--unregister";

fn main() {
    match std::env::args().nth(1).as_deref() {
        // 看门进程（Linux）：`process::host_job` 登记子进程时以 current_exe 带这个参数再起一次自己，
        // 纯终端宿主的 current_exe 就是本程序，所以这里也要最先认它，不读配置、不起宿主。
        #[cfg(target_os = "linux")]
        Some(agent_desktop::HOST_WATCHDOG_ARG) => {
            std::process::exit(agent_desktop::run_host_watchdog())
        }
        Some("--version" | "-V") => {
            println!("{}", version_line());
            return;
        }
        Some(UNREGISTER_FLAG) => std::process::exit(agent_desktop::unregister_stabledge_host()),
        _ => {}
    }
    std::process::exit(agent_desktop::run_stabledge_host());
}

fn version_line() -> String {
    format!("stabledge-host {APP_VERSION}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_line_is_program_name_and_package_version() {
        assert_eq!(
            super::version_line(),
            format!("stabledge-host {}", env!("CARGO_PKG_VERSION"))
        );
    }
}
