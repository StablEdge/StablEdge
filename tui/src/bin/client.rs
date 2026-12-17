//! `stabledge-tui`（所有包共用的终端客户端，feature `client-bin`）。
//!
//! 不链宿主库，不能在本进程里起宿主。已有宿主就连，能找到宿主程序就拉起（同目录的
//! `stabledge-host` 优先，其次图形版 `--headless`）；都没有时报错退出。已下线的 `--embedded`
//! 固定报错（0.4.8 删）。`--self-check` 照同一套找法拉起一个隔离的自检宿主（见 `self_check`）。
//! `app-server` 是 GUI 壳的 stdio 转发器（见 `app_server`），那条路径上 stdout 只放协议帧。
//! `acp` / `exec` 是无界面前端（见 `headless`），`login` 只进登录页、登录成功就退出。
//!
//! 编译：`cargo build --release --manifest-path tui/Cargo.toml --features client-bin --bin stabledge-tui`

use stabledge_tui_client::app_server::{self, Launcher};
use stabledge_tui_client::headless::{self, Package};
use stabledge_tui_client::i18n::t;
use stabledge_tui_client::{self as tui, Cli, HostPlan};

/// 没有可用宿主时的退出码（与「不在终端里运行」同为 2：运行环境不满足）。
const EXIT_NO_HOST: i32 = 2;
/// 提示文案的语言键（`src/i18n/locales/<语言>/tui.json`）。
const NO_HOST_KEY: &str = "tui:cli.clientNoHost";
/// `--embedded` 的提示（0.4.8 随参数一起删）。
const EMBEDDED_UNSUPPORTED_KEY: &str = "tui:cli.clientNoEmbedded";
/// 应用版本：出包时用环境变量 `STABLEDGE_APP_VERSION` 传入 tauri.conf 的 version；
/// 没传时退回客户端库自己的版本。
const APP_VERSION: &str = match option_env!("STABLEDGE_APP_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

fn main() {
    tui::set_app_version(APP_VERSION);
    // Windows Terminal fragment 的目录名跟数据根目录名走（内部版是 `StablEdge Internal`），与宿主一致。
    tui::set_channel(stabledge_storage_locator::DATA_DIR_NAME);
    // Me 在 Windows 上登记本机这份终端版，图形包的 seme 靠它转交（只有 Me 做，尽力而为）。
    headless::runtime_registry::refresh_current(APP_VERSION);
    let options = match Cli::parse(std::env::args().skip(1)) {
        Cli::Version => {
            tui::print_version(APP_VERSION);
            // Me、Windows：第二行起说来源、路径和 PATH 里另一个 seme（第一行打包检查要认，不动）。
            return headless::version_info::print_extra(
                headless::version_info::Own::terminal(),
                APP_VERSION,
            );
        }
        Cli::Help => return tui::print_help(),
        Cli::EmbeddedRemoved => fail(EMBEDDED_UNSUPPORTED_KEY),
        Cli::StopHost => std::process::exit(tui::stop_host()),
        Cli::LogBundle(dir) => std::process::exit(tui::log_bundle::run(dir)),
        Cli::SelfCheck => std::process::exit(tui::self_check()),
        Cli::RemoveWtProfile => std::process::exit(tui::remove_wt_profile()),
        Cli::AppServer {
            print_schema: true, ..
        } => std::process::exit(app_server::print_schema()),
        Cli::AppServer { spawn, .. } => {
            let launcher = if spawn {
                Launcher::FindHost
            } else {
                Launcher::Never
            };
            std::process::exit(app_server::run_stdio(launcher))
        }
        Cli::Acp { spawn } => {
            let launcher = if spawn {
                Launcher::FindHost
            } else {
                Launcher::Never
            };
            std::process::exit(headless::acp::run(launcher, Package::Terminal))
        }
        Cli::Exec(args) => std::process::exit(headless::exec::run(
            &args,
            Launcher::FindHost,
            Package::Terminal,
        )),
        Cli::Run(options) | Cli::Login(options) => options,
    };
    match tui::plan_host(options) {
        HostPlan::NoHost => fail(NO_HOST_KEY),
        HostPlan::External(fallback) => std::process::exit(tui::run(fallback)),
    }
}

/// 运行环境不满足：打印提示，以 [`EXIT_NO_HOST`] 退出。
fn fail(key: &str) -> ! {
    eprintln!("{}", t(key));
    std::process::exit(EXIT_NO_HOST);
}
