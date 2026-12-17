//! 登录页窗口锁前后的「最大化 / 全屏」记忆（内测 0029）。
//!
//! 退出登录时 `window_lock_size` 会先退出全屏、取消最大化，再缩到登录尺寸；window-state
//! 插件只记 SIZE（见 `app_lifecycle` 注册插件处的 `StateFlags::SIZE`），而且只在进程退出时
//! 落盘，所以锁定前的展开态没有任何地方保存，重新登录后 `window_unlock_size` 只能停在
//! 窗口化。这里按窗口 label 记下锁定前的展开态，解锁时还原。
//!
//! 只在第一次锁定时记：登录页挂载期间的重复锁定（StrictMode 双挂载、Fast Refresh）看到的
//! 已经是登录尺寸，不能用「窗口化」覆盖掉真正要还原的全屏。解锁时无论成败都先取走记录，
//! 失败的解锁不会把旧状态带到下一次登录。
//!
//! 登录页的尺寸约束（0007）也收在这里：登录尺寸只作初始尺寸与下限，不再锁上限，
//! 窗口可缩放、可最大化，内容由前端按窗口居中自适应。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tauri::{LogicalSize, Window};

/// 登录页窗口约束：`min` 为下限，`max` 为 `None` 表示不限上限。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LoginWindowConstraints {
    pub(crate) min: LogicalSize<f64>,
    pub(crate) max: Option<LogicalSize<f64>>,
    pub(crate) resizable: bool,
}

/// 登录尺寸 `width × height` 对应的约束。下限保留：登录卡片 + 背景按 4:3 设计，
/// 再小会挤压卡片；上限放开，允许拖大与最大化（0007 前是 min = max = 登录尺寸）。
pub(crate) fn login_window_constraints(width: f64, height: f64) -> LoginWindowConstraints {
    LoginWindowConstraints {
        min: LogicalSize { width, height },
        max: None,
        resizable: true,
    }
}

/// 锁定前窗口的展开态；`None` 表示窗口化，解锁后保持现状。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExpandedState {
    Fullscreen,
    Maximized,
}

impl ExpandedState {
    /// 全屏优先：最大化窗口再进全屏时，退出全屏后仍是最大化，两个标志会同时为真；
    /// 用户离开时看到的是全屏，回来也应是全屏。
    pub(crate) fn from_flags(fullscreen: bool, maximized: bool) -> Option<Self> {
        if fullscreen {
            Some(Self::Fullscreen)
        } else if maximized {
            Some(Self::Maximized)
        } else {
            None
        }
    }
}

/// 按窗口 label 记录待还原的展开态（纯数据，便于单测）。
#[derive(Debug, Default)]
pub(crate) struct LoginRestoreBook {
    entries: HashMap<String, Option<ExpandedState>>,
}

impl LoginRestoreBook {
    /// 记下锁定前的展开态；该窗口已有未取走的记录时不覆盖，返回是否写入。
    pub(crate) fn remember(&mut self, label: &str, state: Option<ExpandedState>) -> bool {
        if self.entries.contains_key(label) {
            return false;
        }
        self.entries.insert(label.to_owned(), state);
        true
    }

    /// 取走并清除该窗口的记录。
    pub(crate) fn take(&mut self, label: &str) -> Option<ExpandedState> {
        self.entries.remove(label).flatten()
    }
}

fn book() -> &'static Mutex<LoginRestoreBook> {
    static BOOK: OnceLock<Mutex<LoginRestoreBook>> = OnceLock::new();
    BOOK.get_or_init(|| Mutex::new(LoginRestoreBook::default()))
}

/// `window_lock_size` 收起窗口前调用：记下这次锁定前的展开态。
pub(crate) fn remember(label: &str, fullscreen: bool, maximized: bool) {
    let state = ExpandedState::from_flags(fullscreen, maximized);
    if let Ok(mut guard) = book().lock() {
        guard.remember(label, state);
    }
}

/// `window_unlock_size` 开头调用：取走该窗口待还原的展开态。
pub(crate) fn take(label: &str) -> Option<ExpandedState> {
    book().lock().ok().and_then(|mut guard| guard.take(label))
}

/// 解除尺寸锁之后把窗口还原到锁定前的展开态；失败时返回子步骤名供命令拼错误信息。
pub(crate) fn apply(
    window: &Window,
    state: Option<ExpandedState>,
) -> Result<(), (&'static str, tauri::Error)> {
    match state {
        Some(ExpandedState::Fullscreen) => window
            .set_fullscreen(true)
            .map_err(|e| ("restore_fullscreen", e)),
        Some(ExpandedState::Maximized) => window.maximize().map_err(|e| ("restore_maximize", e)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_window_constraints_keep_min_but_allow_resize_and_maximize() {
        let rules = login_window_constraints(960.0, 720.0);
        assert_eq!(
            rules.min,
            LogicalSize {
                width: 960.0,
                height: 720.0
            }
        );
        assert_eq!(rules.max, None);
        assert!(rules.resizable);
    }

    #[test]
    fn login_restore_prefers_fullscreen_over_maximized() {
        assert_eq!(
            ExpandedState::from_flags(true, true),
            Some(ExpandedState::Fullscreen)
        );
        assert_eq!(
            ExpandedState::from_flags(true, false),
            Some(ExpandedState::Fullscreen)
        );
        assert_eq!(
            ExpandedState::from_flags(false, true),
            Some(ExpandedState::Maximized)
        );
        assert_eq!(ExpandedState::from_flags(false, false), None);
    }

    #[test]
    fn login_restore_round_trips_fullscreen_once() {
        let mut book = LoginRestoreBook::default();
        assert!(book.remember("main", Some(ExpandedState::Fullscreen)));
        assert_eq!(book.take("main"), Some(ExpandedState::Fullscreen));
        // 取走即清除：下一次解锁不会再还原。
        assert_eq!(book.take("main"), None);
    }

    #[test]
    fn login_restore_repeated_lock_keeps_first_state() {
        let mut book = LoginRestoreBook::default();
        assert!(book.remember("main", Some(ExpandedState::Maximized)));
        // 登录页重复挂载时窗口已是登录尺寸，不能用窗口化覆盖。
        assert!(!book.remember("main", None));
        assert_eq!(book.take("main"), Some(ExpandedState::Maximized));
    }

    #[test]
    fn login_restore_is_scoped_per_window_label() {
        let mut book = LoginRestoreBook::default();
        book.remember("main", Some(ExpandedState::Fullscreen));
        book.remember("workspace-1-1", None);
        assert_eq!(book.take("workspace-1-1"), None);
        assert_eq!(book.take("main"), Some(ExpandedState::Fullscreen));
    }

    #[test]
    fn login_restore_windowed_lock_restores_nothing() {
        let mut book = LoginRestoreBook::default();
        book.remember("main", None);
        assert_eq!(book.take("main"), None);
        // 冷启动从未锁过的窗口解锁也什么都不做。
        assert_eq!(book.take("never-locked"), None);
    }
}
