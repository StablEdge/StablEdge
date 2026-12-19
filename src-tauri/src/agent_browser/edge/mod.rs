//! 系统浏览器 headless + CDP 后端：Windows 上驱动系统 Edge，Linux 上驱动用户装的 Google Chrome（没有时用 Chromium）。
//! 目录名和类型名里的 Edge 是历史叫法。
//!
//! - `flavor`：两种浏览器的全部差别（名字、专属启动参数、能不能开屏外真实窗口、被拦时的提示）；
//! - [`locate`]：找 `msedge.exe` 并校验版本；
//! - [`chrome_locate`]：Linux 上按候选表（Google Chrome、Chromium）找浏览器并校验版本，找不到、太旧时给出工具错误；
//! - `exe_source`：可执行文件是启动时定好的，还是用到时才找；
//! - [`process`]：子进程生命周期与管道握手；`launch_args`：启动参数；
//! - `launch_plan`：启动失败后的分支选择（更新挂起→新版本目录 exe，否则换干净 profile；
//!   Linux 上只有换目录这一支）；`pending_update` / `install_probe`：识别 Edge 待完成的更新、
//!   读 EdgeUpdate 注册表与文件版本（Linux 上一律报「没挂起」）；`codes`：启动失败的错误码与
//!   Windows 上的报错文案；`diagnosis`：失败现场（进程树、EdgeUpdate 进程）诊断日志，Linux 上是
//!   `diagnosis_linux.rs` 的空替身；`leftover`：兜底启动前结束首次启动的 Job 并限时等它退完；
//!   `launch_failure`：读浏览器自己的输出、单次启动失败转工具错误，以及 Linux 上写 Chrome
//!   名字的报错句；
//! - `launcher` / `child`：带 CRT fd 3/4 管道句柄拉起 Edge、子进程句柄与退出看门；
//!   Linux 上是 `launcher_linux.rs` / `child_linux.rs`，对外接口相同；
//! - [`transport`] / [`pipe`]：CDP 传输层抽象与 `--remote-debugging-pipe` 实现
//!   （**不开任何 TCP 调试端口**）；
//! - [`cdp`]：最小 CDP 客户端（按 id 匹配应答、事件广播、守卫事件无界通道）；
//! - [`file_guard`]：页面内 `file://` 请求守卫（自动附加 + `Fetch` 拦截，fail closed）；
//! - [`backend`]：[`backend::EdgeCdpBackend`] 实现 [`super::backend::BrowserBackend`]；
//!   `tab`：建标签（等守卫就绪）、导航、求值等标签级辅助；
//! - [`antibot`]：反爬拦截页识别、计数与 headless → 屏外真实窗口升级；
//! - [`keys`]：press_key 的按键表（键名 → CDP 按键事件 / insertText），用户标签共用；
//! - [`shared_chrome`]：Linux 上用户看得见的专用 Chrome（全应用一个，资料目录固定，不经
//!   [`backend`]）；[`shared_chrome_clear`] 是设置里「清除浏览数据」清它的 Cookie 和缓存的做法；
//! - `sweep`：已停用的启动时孤儿清扫，只保留停用原因。

mod actions;
pub mod antibot;
pub mod backend;
pub mod cdp;
#[cfg(windows)]
mod child;
#[cfg(target_os = "linux")]
#[path = "child_linux.rs"]
mod child;
// 查找逻辑在非 Linux 上只有单测会用到，正式编译里属于预期内的未用代码。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub mod chrome_locate;
// Linux 上只用到退出码和更新挂起那几句，写 Edge 的报错文案是预期内的未用代码。
#[cfg_attr(target_os = "linux", allow(dead_code))]
mod codes;
mod cookie_inject;
#[cfg(windows)]
mod diagnosis;
#[cfg(target_os = "linux")]
#[path = "diagnosis_linux.rs"]
mod diagnosis;
mod exe_source;
pub mod file_guard;
#[cfg(test)]
mod file_guard_smoke_tests;
mod flavor;
mod install_probe;
mod isolation;
pub mod keys;
mod launch_args;
mod launch_failure;
mod launch_plan;
#[cfg(windows)]
mod launcher;
#[cfg(target_os = "linux")]
#[path = "launcher_linux.rs"]
mod launcher;
mod leftover;
// 反过来，Linux 上不找 Edge，`locate_edge` 只剩单测在用。
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub mod locate;
mod pending_update;
pub mod pipe;
#[cfg(test)]
mod pipe_smoke_tests;
pub mod process;
pub mod scripts;
// 专用 Chrome 只在 Linux 上接线；别的平台上只有单测会用到，属于预期内的未用代码。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub mod shared_chrome;
// 同上：清专用 Chrome 的数据也只在 Linux 上接线。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub mod shared_chrome_clear;
#[cfg(test)]
mod smoke_support;
#[cfg(test)]
mod smoke_tests;
mod sweep;
mod tab;
pub mod transport;

pub use backend::{EdgeCdpBackend, ProfileDirProvider};

/// 浏览器进程树的兜底句柄，[`process::EdgeProcess`] 拿着它直到自己被丢弃。Windows 上是 Job；
/// Linux 上没有这样的东西（整个进程组由 `child` 结束），用一个造不出值的类型占位。
#[cfg(windows)]
type TreeGuard = crate::process::windows_job::KillOnDropJob;
#[cfg(target_os = "linux")]
type TreeGuard = launcher::NoTreeGuard;

use super::backend::{fallback, BrowserBackend};
use super::file_access::SharedFileJudge;
use std::sync::Arc;

/// 选择后端。被环境变量强制时回落 [`fallback`]（图形版是内嵌 WebView2，纯终端宿主是报「需要 Edge」
/// 的占位后端）；否则按平台走 `select_system_browser`。`file_judge` 交给 CDP 后端判定页面内的
/// `file://` 请求；WebView2 拦不住页面内请求，入口直接拒绝 `file://`（见 `service::file_entry`）。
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
    select_system_browser(profile_dir, file_judge)
}

/// Linux：用 Google Chrome，没有时用 Chromium（见 [`chrome_locate`]），而且拖到第一次真要起浏览器时才找（用户
/// 可能之后才装）。找不到、
/// 太旧时由工具报错说明，不回落内嵌标签：回落的标签和用户共用默认身份，外部任务会话也隔离不了。
#[cfg(target_os = "linux")]
fn select_system_browser(
    profile_dir: ProfileDirProvider,
    file_judge: SharedFileJudge,
) -> Arc<dyn BrowserBackend> {
    tracing::info!(
        target: "stabledge::agent_browser",
        "agent browser backend: google chrome or chromium cdp (located on first use)"
    );
    let source = exe_source::ExeSource::lazy(Arc::new(chrome_locate::resolve_exe));
    EdgeCdpBackend::with_file_judge(source, profile_dir, file_judge)
}

/// 用户看得见的专用 Chrome（见 [`shared_chrome`]）：只有 Linux 上有。和后台浏览器找的是同一个
/// 浏览器（Google Chrome 优先，其次 Chromium），也是用到时才找；`profile_dir` 每次启动时现取，切换账号后自然换到新账号的目录。
#[cfg(target_os = "linux")]
pub fn select_shared_chrome(
    profile_dir: ProfileDirProvider,
) -> Option<Arc<shared_chrome::SharedChrome>> {
    let source = exe_source::ExeSource::lazy(Arc::new(chrome_locate::resolve_exe));
    Some(Arc::new(shared_chrome::SharedChrome::new(
        source,
        profile_dir,
    )))
}

/// 其它平台没有专用 Chrome：用户看的页面在应用内嵌的浏览器标签里。
#[cfg(not(target_os = "linux"))]
pub fn select_shared_chrome(
    _profile_dir: ProfileDirProvider,
) -> Option<Arc<shared_chrome::SharedChrome>> {
    None
}

/// 其它平台：默认系统 Edge，缺失 / 过旧时回落内嵌 WebView2 并记 warn。
#[cfg(not(target_os = "linux"))]
fn select_system_browser(
    profile_dir: ProfileDirProvider,
    file_judge: SharedFileJudge,
) -> Arc<dyn BrowserBackend> {
    match locate::locate_edge() {
        Some(install) => {
            tracing::info!(
                target: "stabledge::agent_browser",
                exe = %install.exe.display(),
                major = ?install.major_version,
                "agent browser backend: edge cdp"
            );
            EdgeCdpBackend::with_file_judge(install.exe, profile_dir, file_judge)
        }
        None => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                "system Edge not found or too old; using fallback backend"
            );
            fallback()
        }
    }
}
