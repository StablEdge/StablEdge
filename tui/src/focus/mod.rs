//! 终端版专注（`docs/tui/专注-桥协议草案.md`「客户端交互」）：Agent 盯终端、屏幕、窗口，
//! 有变化就由宿主的 runner 自动发一轮。这里只放客户端状态；浮层状态机在 [`panel`]，
//! 专注条排版在 [`bar`]，文案键在 [`text`]，挂在 App 上的部分在 `app::focus`。

pub mod bar;
pub mod panel;
pub mod text;

use std::collections::HashMap;
use std::time::Instant;

use serde_json::{json, Map, Value};

pub use panel::{Entry, Panel, PanelMode, Stage};

use crate::protocol::focus::{FocusCaps, FocusStatus, PickedTarget, Watch};

/// 小窗是为谁开的。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickPurpose {
    /// 浮层里的「选择屏幕 / 窗口…」。
    Panel,
    /// `/focus edit <序号>`：改这个目标的屏蔽与裁切。
    Edit { watch_id: String, key: String },
}

/// 在等的 `focus.pick`（异步：小窗开着时界面照常响应，Esc 只放弃本地等待）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingPick {
    pub id: u64,
    pub purpose: PickPurpose,
}

#[derive(Default)]
pub struct FocusState {
    /// `hello.focus`；`None` 是宿主不支持。
    pub caps: Option<FocusCaps>,
    /// 正在专注时的状态。
    pub status: Option<FocusStatus>,
    pub pick: Option<PendingPick>,
    /// 专注中第一次按 Esc 的时刻（再按一次才结束）。
    pub esc_armed: Option<Instant>,
    /// 本地记下的屏幕 / 窗口（key → 选中时的目标、屏蔽裁切），`/focus edit` 当 `initial` 用。
    pub known: HashMap<String, (PickedTarget, Option<Value>)>,
}

impl FocusState {
    pub fn is_active(&self) -> bool {
        self.status.as_ref().is_some_and(|s| s.active)
    }

    pub fn thread_id(&self) -> Option<&str> {
        self.status.as_ref().map(|s| s.thread_id.as_str())
    }

    /// 断线、换账号：本地状态全清。
    pub fn reset(&mut self) {
        self.status = None;
        self.pick = None;
        self.esc_armed = None;
    }

    pub fn remember(&mut self, entries: &[Entry]) {
        for entry in entries {
            if let Entry::Visual { target, regions } = entry {
                self.known
                    .insert(target.key.clone(), (target.clone(), regions.clone()));
            }
        }
    }

    /// 收下新状态；返回这次新断开的目标（之前在盯、现在丢了）。
    pub fn apply(&mut self, next: FocusStatus) -> Vec<Watch> {
        let before = self.status.take().unwrap_or_default();
        let fresh: Vec<Watch> = next
            .watches
            .iter()
            .filter(|w| w.is_lost())
            .filter(|w| {
                !before
                    .watches
                    .iter()
                    .any(|b| b.watch_id == w.watch_id && b.is_lost())
            })
            .cloned()
            .collect();
        self.status = next.active.then_some(next);
        fresh
    }

    /// 第 `n` 个（从 1 数）在盯的目标。
    pub fn watch(&self, n: usize) -> Option<&Watch> {
        let status = self.status.as_ref()?;
        n.checked_sub(1).and_then(|i| status.watches.get(i))
    }

    /// `/focus edit` 给小窗的 `initial`：宿主状态里带了目标就用它，否则用本地记的。
    pub fn edit_initial(&self, watch: &Watch) -> Option<Value> {
        let (target, regions) = match (&watch.target, self.known.get(&watch.key)) {
            (Some(target), _) => (
                PickedTarget {
                    key: watch.key.clone(),
                    target: target.clone(),
                    label: watch.label.clone(),
                    minimized: false,
                },
                watch.regions.clone(),
            ),
            (None, Some((target, regions))) => (target.clone(), regions.clone()),
            (None, None) => return None,
        };
        let mut map = Map::new();
        if let Some(regions) = regions {
            map.insert(watch.key.clone(), regions);
        }
        let target = serde_json::to_value(target).unwrap_or_default();
        Some(json!({ "targets": [target], "regions": map }))
    }
}

/// 宿主要排除的本进程窗口（防自激，草案「范围」第 1 条）：`client_pid`，Windows 上再带 `console_hwnd`。
pub fn add_client_identity(params: &mut Value) {
    params["client_pid"] = Value::from(std::process::id());
    if let Some(hwnd) = console_hwnd() {
        params["console_hwnd"] = Value::from(hwnd);
    }
}

/// 本控制台的窗口句柄（`GetConsoleWindow`）；没有控制台时为 `None`。
/// kernel32 是标准库在 Windows 上本来就链接的系统库，不新增依赖。
#[cfg(windows)]
fn console_hwnd() -> Option<u64> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleWindow() -> *mut std::ffi::c_void;
    }
    // SAFETY: GetConsoleWindow 没有参数、不读写调用方内存，只返回一个句柄值（可能为空）。
    let hwnd = unsafe { GetConsoleWindow() };
    (!hwnd.is_null()).then_some(hwnd as usize as u64)
}

#[cfg(not(windows))]
fn console_hwnd() -> Option<u64> {
    None
}

#[cfg(test)]
mod protocol_tests;
#[cfg(test)]
mod tests;
