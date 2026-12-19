//! 系统 Edge headless + CDP 后端。
//!
//! - [`locate`]：找 `msedge.exe` 并校验版本；
//! - [`process`]：子进程生命周期、启动参数与管道握手；
//! - `launch_plan`：启动失败后的分支选择（更新挂起→新版本目录 exe，否则换干净 profile）；
//!   `pending_update` / `install_probe`：识别 Edge 待完成的更新、读 EdgeUpdate 注册表与文件版本；
//!   `codes`：启动失败的错误码与报错文案；`diagnosis`：失败现场（进程树、EdgeUpdate 进程）诊断日志；
//!   `leftover`：兜底启动前结束首次启动的 Job 并限时等它退完；
//! - `launcher` / `child`：带 CRT fd 3/4 管道句柄拉起 Edge、子进程句柄与退出看门；
//! - [`transport`] / [`pipe`]：CDP 传输层抽象与 `--remote-debugging-pipe` 实现
//!   （**不开任何 TCP 调试端口**）；
//! - [`cdp`]：最小 CDP 客户端（按 id 匹配应答、事件广播、守卫事件无界通道）；
//! - [`file_guard`]：页面内 `file://` 请求守卫（自动附加 + `Fetch` 拦截，fail closed）；
//! - [`backend`]：[`backend::EdgeCdpBackend`] 实现 [`super::backend::BrowserBackend`]；
//!   `tab`：建标签（等守卫就绪）、导航、求值等标签级辅助；
//! - [`antibot`]：反爬拦截页识别、计数与 headless → 屏外真实窗口升级；
//! - [`keys`]：press_key 的按键表（键名 → CDP 按键事件 / insertText），用户标签共用；
//! - `sweep`：已停用的启动时孤儿清扫，只保留停用原因。

mod actions;
pub mod antibot;
pub mod backend;
pub mod cdp;
// macOS：domode 的 child / launcher 是 Windows 专用实现，mac 换同接口的 POSIX 版（保护清单 §51）。
#[cfg_attr(target_os = "macos", path = "child_macos.rs")]
mod child;
mod codes;
mod cookie_inject;
mod diagnosis;
pub mod file_guard;
#[cfg(test)]
mod file_guard_smoke_tests;
mod install_probe;
mod isolation;
pub mod keys;
mod launch_plan;
#[cfg_attr(target_os = "macos", path = "launcher_macos.rs")]
mod launcher;
mod leftover;
pub mod locate;
mod pending_update;
pub mod pipe;
#[cfg(test)]
mod pipe_smoke_tests;
pub mod process;
pub mod scripts;
#[cfg(test)]
mod smoke_tests;
mod sweep;
mod tab;
pub mod transport;

pub use backend::{EdgeCdpBackend, ProfileDirProvider};

use super::backend::{fallback, BrowserBackend};
use super::file_access::SharedFileJudge;
use std::sync::Arc;

/// 按环境与 Edge 可用性选择后端：默认 Edge，缺失 / 过旧 / 被环境变量强制时回落
/// [`fallback`]（图形版是内嵌 WebView2，纯终端宿主是报「需要 Edge」的占位后端）并记 warn。`file_judge` 交给 Edge 后端判定页面内的 `file://` 请求；
/// WebView2 拦不住页面内请求，入口直接拒绝 `file://`（见 `service::file_entry`）。
pub fn select_backend(
    profile_dir: ProfileDirProvider,
    file_judge: SharedFileJudge,
) -> Arc<dyn BrowserBackend> {
    let forced = std::env::var(locate::BACKEND_ENV)
        .ok()
        .map(|v| v.trim().to_ascii_lowercase());
    if forced.as_deref() == Some("webview2") {
        tracing::warn!(
            target: "stabledge::agent_browser",
            "agent browser backend forced to webview2 by env; using fallback backend"
        );
        return fallback();
    }
    // macOS：装了 Chromium 系浏览器时默认仍走 CDP（真实按键 / 点击），但允许用环境变量
    // 强制内置 WebKit（登录态与内嵌浏览器天然共享、不碰用户的浏览器）。
    #[cfg(target_os = "macos")]
    if forced.as_deref() == Some(locate::FORCE_WEBKIT) {
        tracing::info!(
            target: "stabledge::agent_browser",
            "agent browser backend forced to hidden wkwebview by env"
        );
        return fallback_backend(profile_dir);
    }
    #[cfg(target_os = "macos")]
    let fallback_profile_dir = profile_dir.clone();
    match locate::locate_edge() {
        Some(install) => {
            tracing::info!(
                target: "stabledge::agent_browser",
                exe = %install.exe.display(),
                major = ?install.major_version,
                product = locate::product_name_for_exe(&install.exe),
                "agent browser backend: edge cdp"
            );
            EdgeCdpBackend::with_file_judge(install.exe, profile_dir, file_judge)
        }
        None => fallback_backend(
            #[cfg(target_os = "macos")]
            fallback_profile_dir,
        ),
    }
}

/// Chromium 系不可用时的承载后端。
///
/// macOS 上这**不是降级**：系统自带的 Safari 不支持 CDP（只有 WebKit Inspector /
/// `safaridriver`，后者不支持 headless 且会抢占用户的 Safari），所以隐藏 WKWebView
/// 就是本平台的正式后端；只有用户另装了 Chromium 系浏览器时才升级到 CDP。
///
/// 纯终端宿主（未开 `gui`）没有 WebView，mac 上也走 [`fallback`] 的占位后端。
fn fallback_backend(
    #[cfg(target_os = "macos")] profile_dir: ProfileDirProvider,
) -> Arc<dyn BrowserBackend> {
    #[cfg(all(target_os = "macos", feature = "gui"))]
    {
        tracing::info!(
            target: "stabledge::agent_browser",
            "agent browser backend: hidden wkwebview"
        );
        Arc::new(super::backend::webkit_hidden::WebkitHiddenBackend::new(
            profile_dir,
        ))
    }
    #[cfg(not(all(target_os = "macos", feature = "gui")))]
    {
        #[cfg(target_os = "macos")]
        let _ = profile_dir;
        tracing::warn!(
            target: "stabledge::agent_browser",
            "system Edge not found or too old; using fallback backend"
        );
        fallback()
    }
}
