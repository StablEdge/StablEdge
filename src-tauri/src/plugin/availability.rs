//! 本平台开不开放插件。
//!
//! 图形版在所有系统上都开放插件（用户 11-23 15:5x 更正：「是 tui 不支持插件结构，不是 gui 不支持插件」，
//! 11-20「Linux 首版不开放」作废；12-04 18:05 用户再次确认图形版打开）。不开放的只剩 Linux 上的纯终端宿主
//! （`terminal-host` 构建、不带 `gui`）：TUI 首版先关着插件（用户 11-23 16:5x），以后单独出一版打开。
//! 不开放时界面入口由前端藏掉（纯终端版没有前端）；这里是宿主的兜底：装、启用、创作预览、开发安装都进不来。
//!
//! 做法是一条规则加一张表，命令实现里不写平台判断：
//! - [`open`]：本平台开不开放，编译期定。以后开放只改 `OPEN_BY_DEFAULT` 这一处。
//! - [`CLOSED_COMMANDS`]：不开放时在分发前就拒绝的命令。只列「会让插件进来或跑起来」的入口；
//!   停用、卸载、读配置不在表里（整份拷贝数据目录带来的插件要能停、能卸）。
//! - [`guarded`]：包在命令分发闭包外面（`lib.rs`），和插件窗口守卫（`window::guard`）是同一种接法。
//!
//! 不走这张表的四处各自问 [`open`]：`plugin_list` 不列、`commands::file_open` 不收 `.seplugin`、
//! 每轮对话下发给 sidecar 的创作模式开关一律当关（`commands::agent::stream_turn`）、
//! 对话不接入任何插件（`commands::agent::activation::is_activatable`，桌面和远程会话共用）。
//!
//! 模型那一侧由 sidecar 自己收口：启动它时经 [`ENV_PLUGINS_OPEN`] 把结论告诉它
//! （`sidecar::launch_env`），不开放时它不把插件工具注册给模型，也不把教人写插件的内置 Skill、
//! 插件自带的 Skill 放进目录（`python/app/plugins/availability.py`）。sidecar 不自己判断平台。
//!
//! 没有做的（已知问题，图形版开放后只剩纯终端宿主涉及）：整份拷贝数据目录带来的已启用插件，宿主仍会按库里的记录去拉它的
//! Worker、跑它的定时任务、开它的常驻窗口。Worker 在 Linux 上只有一个启动点
//! （`plugin::process::linux::spawn_worker`），在那里拒一次就能拦住前两样；没这样做是因为那是
//! 沙箱的启动入口，它的拒绝码有用例按原样断言，端到端用例也从那里起真 Worker，常驻窗口还要另拦。
//! 模型那一侧不受这个影响：工具、Skill、对话接入三处的收口都不看库里的记录。
//!
//! 提前开放（11-23 加的，只给内部试用的包；图形版开放以后只对 Linux 纯终端宿主还有意义）：
//! 默认不开放的构建上，出包时把 `BUILD_PREVIEW` 读的那个变量设成 `1`，这份构建就开放，上面各处跟着 [`open`] 一起变。正式渠道（release）的构建不认
//! 这个开关，设了也不开放；默认就开放的平台上它不起作用。前端的入口读的是同一个变量
//! （`src/platform/hostPlugins.ts`），出包脚本只在打包那一步设它
//! （`scripts/linux/build-packages-core.mjs`）。

#[cfg(feature = "gui")]
use tauri::ipc::Invoke;
#[cfg(feature = "gui")]
use tauri::Wry;

#[cfg(feature = "gui")]
use crate::commands::error::SerializableError;

use crate::storage::data_root::{BUILD_CHANNEL, CHANNEL_RELEASE};

#[cfg(feature = "gui")]
use super::codes::PLUGIN_PLATFORM_UNSUPPORTED;

/// 这份构建默认开不开放插件：图形版（`gui`）和 Linux 以外的系统开放，Linux 纯终端宿主不开放。
const OPEN_BY_DEFAULT: bool = cfg!(any(not(target_os = "linux"), feature = "gui"));

/// 出包时的「提前开放」开关，编译期读进来。变量名带 `VITE_` 前缀是因为前端构建只读得到这个前缀的
/// 变量：两边读同一个变量，才不会一边开一边关。名字在前端和出包脚本里各写了一遍，单测核三处一致。
const BUILD_PREVIEW: Option<&str> = option_env!("VITE_STABLEDGE_PLUGINS_PREVIEW");
/// 开关打开时的取值；别的值、没设都算没开。
const BUILD_PREVIEW_ON: &str = "1";

/// 不开放时拒绝的命令：插件包的安装预览与安装、启用、创作模式的工程授权 / 预览 / 开发安装、
/// 全局服务包的安装预览与安装。名字必须是已注册的命令（单测对着 `command-policy.json` 核）。
/// 拒绝只发生在图形版的命令分发里（[`guarded`]），下面几项只在 `gui` 下编。
#[cfg(feature = "gui")]
pub(crate) const CLOSED_COMMANDS: &[&str] = &[
    "plugin_install_preview",
    "plugin_install",
    "plugin_enable",
    "plugin_studio_grant_open",
    "plugin_studio_preview_start",
    "plugin_studio_dev_install",
    "global_worker_install_preview",
    "global_worker_install",
];

#[cfg(feature = "gui")]
const UNAVAILABLE_MESSAGE: &str = "plugins are not available on this platform yet";

/// 启动 sidecar 时把「本平台开不开放插件」告诉它用的环境变量。名字和两个取值与
/// `python/app/plugins/availability.py` 对齐，改一边要改另一边。
pub(crate) const ENV_PLUGINS_OPEN: &str = "STABLEDGE_PLUGINS_OPEN";
const ENV_VALUE_OPEN: &str = "1";
const ENV_VALUE_CLOSED: &str = "0";

/// 开不开放的规则：默认开放的平台一直开放；默认不开放的平台，只有打开了「提前开放」开关、
/// 并且不是正式渠道的构建才开放。
fn decide(by_default: bool, preview: Option<&str>, channel: Option<&str>) -> bool {
    if by_default {
        return true;
    }
    let release_channel = channel.map(str::trim) == Some(CHANNEL_RELEASE);
    preview == Some(BUILD_PREVIEW_ON) && !release_channel
}

pub(crate) fn open() -> bool {
    decide(OPEN_BY_DEFAULT, BUILD_PREVIEW, BUILD_CHANNEL)
}

/// [`ENV_PLUGINS_OPEN`] 的取值。
pub(crate) fn env_value(open: bool) -> &'static str {
    if open {
        ENV_VALUE_OPEN
    } else {
        ENV_VALUE_CLOSED
    }
}

/// 这条命令在「开 / 不开放」的平台上要不要拒绝。
#[cfg(feature = "gui")]
pub(crate) fn closes(open: bool, command: &str) -> bool {
    !open && CLOSED_COMMANDS.contains(&command)
}

#[cfg(feature = "gui")]
pub(crate) fn unavailable() -> SerializableError {
    SerializableError::new(PLUGIN_PLATFORM_UNSUPPORTED, UNAVAILABLE_MESSAGE)
}

/// 包住命令分发闭包：不开放插件的平台上，表里的命令直接拒绝，不进入命令实现。
/// 开放的平台上原样转给 `inner`。只有图形版有 tauri 命令分发。
#[cfg(feature = "gui")]
pub(crate) fn guarded<F>(inner: F) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static
where
    F: Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
{
    move |invoke| {
        let command = invoke.message.command();
        if !closes(open(), command) {
            return inner(invoke);
        }
        tracing::info!(
            command,
            "plugin command rejected: plugins are closed on this platform"
        );
        invoke.resolver.reject(unavailable());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 拒绝表、拒绝码只在图形版编（见上面），用到它们的用例也只在图形版编；纯终端宿主（terminal-host）的单测要能编过。
    #[cfg(feature = "gui")]
    const COMMAND_POLICY: &str = include_str!("../../command-policy.json");
    /// 「提前开放」开关的变量名，和 `BUILD_PREVIEW` 读的是同一个。
    const BUILD_PREVIEW_ENV: &str = "VITE_STABLEDGE_PLUGINS_PREVIEW";
    const THIS_FILE: &str = include_str!("availability.rs");
    const FRONTEND_GATE: &str = include_str!("../../../src/platform/hostPlugins.ts");
    const PACKAGING_STEPS: &str = include_str!("../../../scripts/linux/build-packages-core.mjs");
    const CHANNEL_INTERNAL: &str = "internal";
    const SWITCH_OFF_VALUES: [Option<&str>; 4] = [None, Some(""), Some("0"), Some("true")];

    #[cfg(feature = "gui")]
    #[test]
    fn nothing_is_closed_where_plugins_are_open() {
        for command in CLOSED_COMMANDS {
            assert!(!closes(true, command), "{command}");
        }
    }

    #[cfg(feature = "gui")]
    #[test]
    fn entry_commands_are_closed_where_plugins_are_not_open() {
        for command in CLOSED_COMMANDS {
            assert!(closes(false, command), "{command}");
        }
    }

    #[cfg(feature = "gui")]
    #[test]
    fn stopping_and_removing_stay_callable_where_plugins_are_not_open() {
        for command in ["plugin_disable", "plugin_uninstall", "plugin_list"] {
            assert!(!closes(false, command), "{command}");
        }
    }

    #[cfg(feature = "gui")]
    #[test]
    fn closed_commands_are_registered_commands() {
        let policy: serde_json::Value = serde_json::from_str(COMMAND_POLICY).expect("policy json");
        let registered: Vec<&str> = policy["commands"]
            .as_array()
            .expect("commands array")
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .collect();
        for command in CLOSED_COMMANDS {
            assert!(registered.contains(command), "{command} is not registered");
        }
    }

    #[cfg(feature = "gui")]
    #[test]
    fn rejection_reuses_the_platform_unsupported_code() {
        let error = unavailable();
        assert_eq!(error.code, PLUGIN_PLATFORM_UNSUPPORTED);
        assert_eq!(error.message, UNAVAILABLE_MESSAGE);
    }

    /// sidecar 按这个名字和这两个值读，改了两边就对不上。
    #[test]
    fn sidecar_is_told_under_the_published_name_and_values() {
        assert_eq!(ENV_PLUGINS_OPEN, "STABLEDGE_PLUGINS_OPEN");
        assert_eq!(env_value(true), "1");
        assert_eq!(env_value(false), "0");
    }

    #[test]
    fn a_platform_open_by_default_stays_open_whatever_the_build_says() {
        for preview in [None, Some(BUILD_PREVIEW_ON)] {
            for channel in [None, Some(CHANNEL_INTERNAL), Some(CHANNEL_RELEASE)] {
                assert!(decide(true, preview, channel), "{preview:?} {channel:?}");
            }
        }
    }

    #[test]
    fn a_closed_platform_opens_only_for_a_preview_build() {
        for channel in [None, Some(CHANNEL_INTERNAL)] {
            assert!(
                decide(false, Some(BUILD_PREVIEW_ON), channel),
                "{channel:?}"
            );
            for preview in SWITCH_OFF_VALUES {
                assert!(!decide(false, preview, channel), "{preview:?} {channel:?}");
            }
        }
    }

    #[test]
    fn the_release_channel_ignores_the_preview_switch() {
        assert!(!decide(
            false,
            Some(BUILD_PREVIEW_ON),
            Some(CHANNEL_RELEASE)
        ));
        assert!(!decide(false, Some(BUILD_PREVIEW_ON), Some(" release ")));
    }

    /// 宿主、前端、出包脚本三处写的是同一个变量名，改一处要改三处。
    #[test]
    fn the_preview_switch_has_one_name_everywhere() {
        for (place, text) in [
            ("hostPlugins.ts", FRONTEND_GATE),
            ("build-packages-core.mjs", PACKAGING_STEPS),
        ] {
            assert!(text.contains(BUILD_PREVIEW_ENV), "{place}");
        }
        let read_at_build = format!("option_env!(\"{BUILD_PREVIEW_ENV}\")");
        assert!(THIS_FILE.contains(&read_at_build));
    }

    /// 用户 11-23 15:5x 更正、12-04 18:05 再确认：Linux 图形版开放插件。
    #[cfg(all(target_os = "linux", feature = "gui"))]
    #[test]
    fn plugins_are_open_in_the_linux_gui_build() {
        assert!(open());
        assert!(!closes(open(), "plugin_install"));
    }

    #[cfg(all(target_os = "linux", not(feature = "gui")))]
    #[test]
    fn plugins_are_closed_in_the_linux_terminal_host_unless_the_build_asked_for_a_preview() {
        assert_eq!(open(), decide(false, BUILD_PREVIEW, BUILD_CHANNEL));
        if BUILD_PREVIEW.is_none() {
            assert!(!open());
        }
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn plugins_are_open_outside_linux() {
        assert!(open());
        assert!(!closes(open(), "plugin_install"));
    }
}
