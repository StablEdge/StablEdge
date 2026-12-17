//! 终端版的构建形态（me 分支专有，总对齐稿 v0.3 §15）。
//!
//! 连上宿主之前就要用到的名字（数据根目录名找桥文件、宿主程序名、单实例锁名）只能按编译期形态取，
//! 由宿主 crate 的 `me` feature 连带打开本 crate 的 `me`；连上之后以宿主在 `hello` 应答里下发的
//! `flavor` 为准（显示名、能力位），终端版不再自己写死。

// `GUI_HOST_NAME`：图形版主程序的文件名（带平台后缀），`bridge::spawn` 找宿主用；`HOST_EXE_STEM`：
// Windows 上小程序拉起的主程序名。Linux 包里主程序另起了名（`PACKAGED_GUI_PROGRAM`），这两个在 Linux
// 生产代码里用不到（HOST_EXE_STEM 只有 Windows 用），只给单测和别的平台，所以那些构建放过未使用。
// `PACKAGED_GUI_PROGRAM`：非 Windows 安装包里图形主程序的文件名（Q-321 甲：`/usr/bin/stabledge` 让给
// 命令行小程序），与宿主 `linux_package_layout::MAIN_PROGRAM` 同值；Windows 上用不到。
#[cfg(not(feature = "me"))]
mod values {
    pub const FLAVOR_NAME: &str = "release";
    /// 状态栏、欢迎横幅里的产品名和标语（语言键）。
    pub const PRODUCT_NAME: &str = "StablEdge";
    pub const TAGLINE_KEY: &str = "tui:welcome.tagline";
    #[allow(dead_code)] // Linux 线在 bridge/host_names_linux.rs 里用
    pub const LINUX_PACKAGE: &str = "stabledge";
    pub const DATA_DIR_NAME: &str = "StablEdge";
    pub const APP_IDENTIFIER: &str = "com.agent-desktop.app";
    #[allow(dead_code)] // 只有 Windows 的小程序找主程序时用（Linux 主程序另有名字）
    pub const HOST_EXE_STEM: &str = "agent-desktop";
    #[cfg_attr(all(target_os = "linux", not(test)), allow(dead_code))]
    pub const GUI_HOST_NAME: &str = if cfg!(windows) {
        "agent-desktop.exe"
    } else {
        "agent-desktop"
    };
    #[cfg_attr(windows, allow(dead_code))]
    pub const PACKAGED_GUI_PROGRAM: &str = "stabledge-desktop";
    pub const TERMINAL_CLI_NAME: &str = "stabledge-tui";
    /// npm 包 `stabledge` 本来就带 `stabledge-tui` 这个命令，不用换。
    pub const NPM_CLI_NAME: Option<&str> = None;
    /// 图形包里命令行小程序的命令名（用户 12-16 定：团队版和客户自部署都叫 `se`）。
    pub const CLI_NAME: &str = "se";
    /// 旧命令名：0.4.7、0.4.8 作别名保留，0.4.9 删。用它启动时往 stderr 提示改名。
    pub const CLI_LEGACY_ALIASES: &[&str] = &["stabledge"];
}

#[cfg(feature = "me")]
mod values {
    pub const FLAVOR_NAME: &str = "me";
    pub const PRODUCT_NAME: &str = "StablEdge Me";
    pub const TAGLINE_KEY: &str = "tui:welcome.taglineMe";
    #[allow(dead_code)] // Linux 线在 bridge/host_names_linux.rs 里用
    pub const LINUX_PACKAGE: &str = "stabledge-me";
    pub const DATA_DIR_NAME: &str = "StablEdge Me";
    pub const APP_IDENTIFIER: &str = "com.stabledge.me";
    #[allow(dead_code)] // 只有 Windows 的小程序找主程序时用（Linux 主程序另有名字）
    pub const HOST_EXE_STEM: &str = "stabledge-me";
    #[cfg_attr(all(target_os = "linux", not(test)), allow(dead_code))]
    pub const GUI_HOST_NAME: &str = if cfg!(windows) {
        "stabledge-me.exe"
    } else {
        "stabledge-me"
    };
    #[cfg_attr(windows, allow(dead_code))]
    pub const PACKAGED_GUI_PROGRAM: &str = "stabledge-me-desktop";
    /// Linux 包把客户端装成 `/usr/bin/seme`（Linux 对齐稿 §7）；Windows 的 zip 里是 `stabledge-tui.exe`。
    pub const TERMINAL_CLI_NAME: &str = if cfg!(target_os = "linux") {
        "seme"
    } else {
        "stabledge-tui"
    };
    /// npm 包 `stabledge-me` 只有 `seme` 这一个命令（`npm/stabledge-me/package.json`）。
    pub const NPM_CLI_NAME: Option<&str> = Some("seme");
    /// Me 图形包里命令行小程序的命令名（用户 12-16 定）。
    pub const CLI_NAME: &str = "seme";
    /// Me 不带旧名别名：`stabledge` 归团队版，两个形态同机安装时不抢。
    pub const CLI_LEGACY_ALIASES: &[&str] = &[];
}

/// `PACKAGED_GUI_PROGRAM`：非 Windows 安装包里图形主程序的文件名（见文件头注释）。
#[cfg_attr(windows, allow(unused_imports))]
pub use values::PACKAGED_GUI_PROGRAM;
/// `GUI_HOST_NAME`：图形版主程序的文件名（带平台后缀），`bridge::spawn` 找宿主用。
/// `FLAVOR_NAME`：和宿主 `flavor::FLAVOR_NAME` 同值，连上后核对 `hello` 里的形态（[`mismatch`]）。
/// `LINUX_PACKAGE`：Linux 包名前缀（纯终端宿主装成 `<LINUX_PACKAGE>-host`），和宿主
/// `flavor_literal!(linux_package)` 同值；Linux 找宿主（`bridge/host_names_linux.rs`）用。
/// `TERMINAL_CLI_NAME` / `NPM_CLI_NAME`：提示里让用户敲的纯终端命令，见 [`terminal_cli_name`]。
/// `CLI_NAME` / `CLI_LEGACY_ALIASES`：图形包里命令行小程序的命令名和旧名别名（`headless::program`）。
#[allow(unused_imports)] // LINUX_PACKAGE 等 Linux 线填好 host_names_linux.rs 才用到
pub use values::{
    APP_IDENTIFIER, CLI_LEGACY_ALIASES, CLI_NAME, DATA_DIR_NAME, FLAVOR_NAME, GUI_HOST_NAME,
    HOST_EXE_STEM, LINUX_PACKAGE, NPM_CLI_NAME, PRODUCT_NAME, TAGLINE_KEY, TERMINAL_CLI_NAME,
};

/// 文案占位 `{{cli}}` 的名字（i18n 没给这个参数时自动填，见 `i18n::tf_in`）。
pub const CLI_PARAM: &str = "cli";

/// 提示里让用户敲的纯终端命令（如 `{{cli}} --stop-host`）：按编译期形态和平台取
/// [`TERMINAL_CLI_NAME`]；本进程是 npm 启动器拉起的、且这个形态的 npm 包命令名不同时，用 npm 的。
/// 图形版宿主渲染时没有安装来源（`bridge::spawn` 不传），取编译期的名字。
pub fn terminal_cli_name() -> &'static str {
    terminal_cli_for(crate::update::launched_by_npm())
}

/// [`terminal_cli_name`] 的本体（纯函数）。
pub fn terminal_cli_for(by_npm: bool) -> &'static str {
    match NPM_CLI_NAME {
        Some(npm) if by_npm => npm,
        _ => TERMINAL_CLI_NAME,
    }
}

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::Value;

/// `hello` 应答里的 `flavor` 字段名（宿主 `tui_bridge/flavor_info.rs` 同名）。
pub const FLAVOR_FIELD: &str = "flavor";

/// 宿主下发的形态信息。老宿主不带 `flavor` 时按团队版处理（能力位全开）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct HostFlavor {
    pub name: String,
    pub display_name: String,
    pub data_dir_name: String,
    #[serde(default)]
    pub caps: BTreeMap<String, bool>,
}

impl HostFlavor {
    /// 能力位；宿主没下发这一位时按开处理（老宿主就是团队版）。
    pub fn cap(&self, key: &str) -> bool {
        self.caps.get(key).copied().unwrap_or(true)
    }
}

static HOST_FLAVOR: OnceLock<HostFlavor> = OnceLock::new();

/// 能力位键名（宿主 `tui_bridge/flavor_info.rs` 同名）。
pub mod caps {
    /// 有没有账号登录：Me 没有，客户端不进登录页、exec / acp 不查登录态。
    pub const ACCOUNT_LOGIN: &str = "account_login";
}

/// 团队版宿主的形态名：老宿主不带 `flavor` 时就是它。
const TEAM_FLAVOR_NAME: &str = "release";

/// 从 `hello` 的结果里取 `flavor` 记下（每个进程只记第一次连上的宿主）。
pub fn remember(hello_result: &Value) {
    if let Some(flavor) = parse(hello_result) {
        let _ = HOST_FLAVOR.set(flavor);
    }
}

fn parse(hello_result: &Value) -> Option<HostFlavor> {
    serde_json::from_value(hello_result.get(FLAVOR_FIELD)?.clone()).ok()
}

/// 已连上宿主的形态；还没连上或老宿主时为 `None`。
pub fn host() -> Option<&'static HostFlavor> {
    HOST_FLAVOR.get()
}

/// 连上的宿主要不要账号登录。还没连上或老宿主时按编译期形态：团队版要，Me 不要。
pub fn account_login() -> bool {
    host().map_or(!cfg!(feature = "me"), |flavor| {
        flavor.cap(caps::ACCOUNT_LOGIN)
    })
}

/// `hello` 里的形态和编进来的不一致时，返回宿主的形态名（老宿主不带 `flavor` 的按团队版）。
/// 两个形态的数据目录、桥文件本来就分开，这是公共保险：全屏和 exec / acp 都核对，不一致就报错退出。
pub fn mismatch(hello_result: &Value) -> Option<String> {
    let name =
        parse(hello_result).map_or_else(|| TEAM_FLAVOR_NAME.to_owned(), |flavor| flavor.name);
    (name != FLAVOR_NAME).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_host_flavor_and_defaults_missing_caps_to_on() {
        let hello = json!({"flavor": {
            "name": "me", "display_name": "StablEdge Me", "data_dir_name": "StablEdge Me",
            "caps": {"account_login": false}
        }});
        let flavor = parse(&hello).expect("flavor");
        assert_eq!(flavor.name, "me");
        assert!(!flavor.cap("account_login"));
        assert!(flavor.cap("mobile_relay"));
    }

    #[test]
    fn old_host_without_flavor_is_none() {
        assert_eq!(parse(&json!({"app_version": "0.4.6"})), None);
    }

    #[test]
    fn hello_flavor_must_match_the_build() {
        let hello = |name: &str| {
            json!({"flavor": {
                "name": name, "display_name": "x", "data_dir_name": "x", "caps": {}
            }})
        };
        assert_eq!(mismatch(&hello(FLAVOR_NAME)), None);
        let other = if FLAVOR_NAME == "me" { "release" } else { "me" };
        assert_eq!(mismatch(&hello(other)), Some(other.to_owned()));
        let old_host = mismatch(&json!({"app_version": "0.4.5"}));
        assert_eq!(old_host.is_some(), cfg!(feature = "me"));
    }

    #[test]
    fn compile_time_names_follow_feature() {
        assert_eq!(cfg!(feature = "me"), FLAVOR_NAME == "me");
        assert_eq!(cfg!(feature = "me"), LINUX_PACKAGE == "stabledge-me");
        assert_eq!(cfg!(feature = "me"), DATA_DIR_NAME.ends_with(" Me"));
        assert_eq!(cfg!(feature = "me"), APP_IDENTIFIER == "com.stabledge.me");
        assert_eq!(DATA_DIR_NAME, stabledge_storage_locator::DATA_DIR_NAME);
        assert!(GUI_HOST_NAME.starts_with(HOST_EXE_STEM));
    }

    #[test]
    fn terminal_command_follows_flavor_platform_and_npm() {
        let linux_me = cfg!(feature = "me") && cfg!(target_os = "linux");
        assert_eq!(TERMINAL_CLI_NAME == "seme", linux_me);
        assert_eq!(terminal_cli_for(false), TERMINAL_CLI_NAME);
        let npm = terminal_cli_for(true);
        if cfg!(feature = "me") {
            assert_eq!(npm, "seme");
        } else {
            assert_eq!(npm, "stabledge-tui");
        }
    }

    #[test]
    fn cli_name_is_typeable_and_not_its_own_alias() {
        let typeable = |name: &str| {
            name.len() >= 2 && name.chars().all(|c| c.is_ascii_lowercase() || c == '-')
        };
        assert!(typeable(CLI_NAME), "{CLI_NAME}");
        let aliases = CLI_LEGACY_ALIASES.to_vec();
        assert!(!aliases.contains(&CLI_NAME));
        assert!(aliases.iter().all(|alias| typeable(alias)));
        // 旧名别名只给团队版；Me 不带，免得同机安装时抢同一个名字。
        assert_eq!(cfg!(feature = "me"), aliases.is_empty());
    }
}
