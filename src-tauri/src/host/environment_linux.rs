//! Linux 上算不算交互图形会话：`DISPLAY` 或 `WAYLAND_DISPLAY` 有一个不是空白。是不是 SSH 登录
//! （`ssh -X` 也会带上 `DISPLAY`）由 `environment.rs` 的 `ssh` 另判，这里不管。
//!
//! 图形版启动前另看一次 [`gtk_display_configured`]：GTK 还认 [`GTK_EXTRA_DISPLAY_VARS`] 这两种显示，
//! 一并算上，免得把起得来的场景拦掉；它们不算交互会话，别处的判断不变。

use std::ffi::OsString;

/// 有其一（非空白）就算有显示器。
pub const DISPLAY_VARS: [&str; 2] = ["DISPLAY", "WAYLAND_DISPLAY"];

/// GTK 另外认的显示：合成器直接递过来的 Wayland 连接（文件描述符）、Broadway。
#[cfg(any(feature = "gui", test))]
pub(crate) const GTK_EXTRA_DISPLAY_VARS: [&str; 2] = ["WAYLAND_SOCKET", "BROADWAY_DISPLAY"];

pub fn interactive_session() -> bool {
    interactive_from(|name| std::env::var_os(name))
}

pub(crate) fn interactive_from(get: impl Fn(&str) -> Option<OsString>) -> bool {
    any_set(&DISPLAY_VARS, get)
}

/// 环境里给 GTK 指了某种显示（只看变量，不去连）。只有图形版用（无窗口宿主不建 GTK）。
#[cfg(feature = "gui")]
pub fn gtk_display_configured() -> bool {
    gtk_display_from(|name| std::env::var_os(name))
}

#[cfg(any(feature = "gui", test))]
pub(crate) fn gtk_display_from(get: impl Fn(&str) -> Option<OsString>) -> bool {
    any_set(&DISPLAY_VARS, &get) || any_set(&GTK_EXTRA_DISPLAY_VARS, &get)
}

fn any_set(names: &[&str], get: impl Fn(&str) -> Option<OsString>) -> bool {
    names
        .iter()
        .any(|name| get(name).is_some_and(|value| !value.to_string_lossy().trim().is_empty()))
}
