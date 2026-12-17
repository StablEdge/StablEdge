//! 外置窗口插件的「常驻 / 手动」（用户 11-14 定）。
//!
//! 外置窗口插件 = 至少一个 workspace 有主窗口（判定见 [`super::main_window`]）。它和无界面插件
//! 共用设置页的「常驻 / 手动」与 `plugin_resident_*` 两条命令，但名单分开存：
//! - 无界面插件 → `user_config.resident_plugin_ids`（每轮签给 Agent，频道与线程安全守卫也读它）；
//! - 外置窗口插件 → `user_config.resident_window_plugin_ids`（登录后随应用启动打开主窗口）。
//!
//! 外置窗口插件只要还装在本机就能设为常驻，未启用也可以（用户 11-14 定：安装对话框里选了常驻、
//! 只点「安装」时也要记住）。打开主窗口的时机：
//! - 设为常驻时插件已启用 → 当场打开；未启用 → 不开，等用户启用；
//! - 用户命令 `plugin_enable` 成功且插件在窗口常驻名单里 → 打开（不抢焦点）；
//! - 授予权限后重开关窗前开着的主窗口；登录后随启动打开（见 [`super::autostart`]）。
//!
//! 本模块放分流与准入的纯判定，上面几处开窗在 `resident_open.rs`（图形版）；旧版随启动设置的
//! 一次性迁移见 `resident_migration.rs`。
//! 开窗一律走 `ops::open_declared`（与随启动同一入口），不另建窗；主窗口都是单实例，已开着的
//! 只复用不重开。

use std::collections::HashSet;

#[cfg(feature = "gui")]
use super::gesture::UserGesture;
use super::main_window::{self, record_windows};
#[cfg(feature = "gui")]
pub(crate) use super::resident_open::{
    close_for_permission_change, open_after_enable, open_after_set_resident, open_on_startup,
    reopen_after_grant,
};
use crate::plugin::manifest::PluginWindowContribution;
#[cfg(feature = "gui")]
use crate::plugin::registry::STATUS_ENABLED;
use crate::plugin::registry::{PluginRecord, STATUS_UNINSTALLED};

/// 用户在设置页把插件改成常驻是一次点击，当场打开的主窗口可以取得焦点。
#[cfg(feature = "gui")]
pub(crate) const RESIDENT_SET_TAKES_FOCUS: bool = true;
/// 设为常驻是用户在宿主界面上的点击，当场开窗是这次点击的直接结果，算用户手势。
#[cfg(feature = "gui")]
pub(crate) const RESIDENT_SET_GESTURE: UserGesture = UserGesture::Confirmed;
/// 授予权限后重开主窗口不抢焦点：用户还在设置页里勾选权限。
#[cfg(feature = "gui")]
pub(crate) const REOPEN_AFTER_GRANT_TAKES_FOCUS: bool = false;
/// 用户勾选的是权限而不是「打开窗口」，重开是宿主代为恢复，不算手势。
#[cfg(feature = "gui")]
pub(crate) const REOPEN_AFTER_GRANT_GESTURE: UserGesture = UserGesture::Absent;
/// 启用后打开主窗口不抢焦点：用户刚在设置页点了启用，还停在设置页。
#[cfg(feature = "gui")]
pub(crate) const ENABLE_OPEN_TAKES_FOCUS: bool = false;
/// 用户点的是「启用」而不是「打开窗口」，开窗是宿主按常驻名单代做的，不算手势。
#[cfg(feature = "gui")]
pub(crate) const ENABLE_OPEN_GESTURE: UserGesture = UserGesture::Absent;
/// `plugin_uninstall` 卸载期间写入的状态：插件包正在移走，不再算装在本机。
const STATUS_UNINSTALLING: &str = "uninstalling";

/// 常驻设置写进哪份名单。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ResidentList {
    /// 无界面插件：签给 Agent。
    Agent,
    /// 外置窗口插件：随应用启动打开主窗口。
    Window,
}

/// 按清单当前声明分流：有主窗口走窗口名单，其余照旧。
pub(crate) fn resident_list_for(windows: &[PluginWindowContribution]) -> ResidentList {
    if main_window::has_main_window(windows) {
        ResidentList::Window
    } else {
        ResidentList::Agent
    }
}

/// 注册表里找不到（已卸载）的插件按无界面处理：只可能是「改回手动」，两份名单都会移除。
pub(crate) fn resident_list_of(record: Option<&PluginRecord>) -> ResidentList {
    record.map_or(ResidentList::Agent, |record| {
        resident_list_for(record_windows(record))
    })
}

/// 外置窗口插件设为常驻的准入：插件包还装在本机即可，启用与否不论（`status` 为 `None` 即
/// 注册表里不存在）。已卸载（墓碑）和正在卸载的不准入；启用中、停用中、启动失败的包都还在。
pub(crate) fn window_resident_admissible(status: Option<&str>) -> bool {
    status.is_some_and(|status| status != STATUS_UNINSTALLED && status != STATUS_UNINSTALLING)
}

/// 设为常驻后要不要当场开窗（纯判定）：只有已启用的才开；未启用的等用户启用时再开。
#[cfg(feature = "gui")]
pub(crate) fn opens_when_set_resident(status: &str) -> bool {
    status == STATUS_ENABLED
}

/// 启用成功后要不要开窗（纯判定）：插件在当前账号的窗口常驻名单里。
#[cfg(feature = "gui")]
pub(crate) fn opens_after_enable(resident_window_ids: &[String], plugin_id: &str) -> bool {
    resident_window_ids.iter().any(|id| id == plugin_id)
}

/// 改写两份名单。改回手动时两份都移除（已卸载、已停用、清单变了的都要拿得掉）；
/// 设为常驻只写分流到的那份，并排到末尾（与原写法一致）。
pub(crate) fn apply_resident_change(
    agent: &mut Vec<String>,
    window: &mut Vec<String>,
    plugin_id: &str,
    list: ResidentList,
    resident: bool,
) {
    if !resident {
        agent.retain(|id| id != plugin_id);
        window.retain(|id| id != plugin_id);
        return;
    }
    let target = match list {
        ResidentList::Agent => agent,
        ResidentList::Window => window,
    };
    target.retain(|id| id != plugin_id);
    target.push(plugin_id.to_string());
}

/// 命令返回给前端的常驻名单：两份并集，去重，先无界面后窗口。
pub(crate) fn resident_union(agent: &[String], window: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    agent
        .iter()
        .chain(window)
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect()
}

/// 从名单里移除插件，返回名单是否变了：没变就不必落盘。
pub(crate) fn remove_plugin_id(ids: &mut Vec<String>, plugin_id: &str) -> bool {
    let before = ids.len();
    ids.retain(|id| id != plugin_id);
    ids.len() != before
}

/// 权限变更后要重开的主窗口（纯判定）：只有「授予」才重开，且只重开关窗前开着的。
#[cfg(feature = "gui")]
pub(crate) fn windows_to_reopen(
    granted: bool,
    main_window_ids: Vec<String>,
    is_open: impl Fn(&str) -> bool,
) -> Vec<String> {
    if !granted {
        return Vec::new();
    }
    main_window_ids
        .into_iter()
        .filter(|window_id| is_open(window_id.as_str()))
        .collect()
}

#[cfg(test)]
#[path = "resident_tests.rs"]
mod tests;
