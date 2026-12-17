//! 两个宿主各自的开机自启项与互斥（方案 C 支10b N22），两种构建都编（即规划里说的「不门控的 core」；
//! 不叫 `core` 是为了不遮住标准库 `core`）。
//!
//! - 图形版 `agent-desktop` 用 [`RUN_VALUE_NAME`]（不变，安装器与 NSIS 卸载模板写同一项）；
//! - 纯终端宿主 `stabledge-host` 用「产品名 + [`TERMINAL_HOST_RUN_VALUE_SUFFIX`]」，数据
//!   `"<stabledge-host>" --autostart`（headless `run()` 忽略这个参数，宿主本来就没有窗口）；
//! - 两项互斥：打开一边时关掉另一边（两个宿主同时自启会抢宿主锁，后起的以 75 退出、图形版还会弹框），
//!   结果里带 `other_disabled` 让界面提示一句；关闭只动自己那一项；
//! - 读状态时的路径纠正（`logic::query`）只碰自己那一项，对方只读。
//!
//! 注册表访问经 [`AutostartStore`]，这里全是纯逻辑，单测用内存实现。

use std::io;
use std::path::Path;

use super::constants::{RUN_VALUE_NAME, TERMINAL_HOST_RUN_VALUE_SUFFIX};
use super::logic::{self, AutostartStore};

/// 线上 `scope` 的两个取值（`settings.autostart.get` 应答）。
pub const SCOPE_GUI: &str = "gui";
pub const SCOPE_HOST: &str = "host";

/// `stabledge-host --unregister` 里本项的退出码（与 `notify` 的同义）。
pub const UNREGISTER_OK: i32 = 0;
pub const UNREGISTER_FAILED: i32 = 1;

/// 哪个宿主的自启项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Gui,
    TerminalHost,
}

impl Side {
    /// 本进程的那一项：纯终端宿主用自己的，其余（含 `--headless` 与终端版内嵌宿主）都是图形版的。
    pub fn current() -> Self {
        if crate::host::role::is_terminal_host() {
            Self::TerminalHost
        } else {
            Self::Gui
        }
    }

    pub fn other(self) -> Self {
        match self {
            Self::Gui => Self::TerminalHost,
            Self::TerminalHost => Self::Gui,
        }
    }

    /// `HKCU\...\Run` 下的值名。
    pub fn value_name(self) -> String {
        match self {
            Self::Gui => RUN_VALUE_NAME.to_owned(),
            Self::TerminalHost => terminal_host_run_value_name(),
        }
    }

    pub fn scope(self) -> &'static str {
        match self {
            Self::Gui => SCOPE_GUI,
            Self::TerminalHost => SCOPE_HOST,
        }
    }
}

/// 纯终端宿主的值名：产品名 + 后缀（与 NSIS `${PRODUCTNAME}TerminalHost` 同）。
pub fn terminal_host_run_value_name() -> String {
    format!(
        "{}{TERMINAL_HOST_RUN_VALUE_SUFFIX}",
        stabledge_storage_locator::DATA_DIR_NAME
    )
}

/// 某一项现在算不算开着（只读，不纠正路径）：有 Run 值、任务管理器里没禁用。
pub fn is_enabled(store: &dyn AutostartStore) -> io::Result<bool> {
    if store.read_run()?.is_none() {
        return Ok(false);
    }
    Ok(!logic::is_disabled_by_user(
        store.read_approved()?.as_deref(),
    ))
}

/// 删掉某一项（Run 值与 StartupApproved 残留），幂等。
pub fn remove(store: &dyn AutostartStore) -> io::Result<()> {
    store.delete_run()?;
    store.delete_approved()
}

/// 开关本方；打开时顺带关掉对方。返回对方是不是因此被关掉了（对方本来就关着为 `false`）。
/// 本方写失败时不动对方。
pub fn apply_exclusive(
    own: &dyn AutostartStore,
    other: &dyn AutostartStore,
    exe: &Path,
    enabled: bool,
) -> io::Result<bool> {
    logic::apply(own, exe, enabled)?;
    if !enabled {
        return Ok(false);
    }
    let was_on = is_enabled(other)?;
    if other.read_run()?.is_some() {
        remove(other)?;
    }
    Ok(was_on)
}

#[cfg(test)]
#[path = "sides_tests.rs"]
mod tests;
