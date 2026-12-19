//! Linux 上专注模式的取帧：在 X11 与 xdg-desktop-portal（Wayland）两个后端之间按能力选。
//!
//! - X11（[`x11`]）：应用自己列出屏幕与窗口，选择器照 Windows 的样子列表选。
//! - portal（[`portal`]）：应用列不出别人的窗口，用户点一下由系统弹框选一块屏或一扇窗，
//!   拿到一路 PipeWire 画面流，取帧取流里的最新一帧。
//!
//! 选哪个按能力，不看桌面环境名：连得上 `$DISPLAY` 且不是 XWayland 用 X11，否则会话总线上有
//! ScreenCast 且给得出来源类型用 portal，都没有就说明原因（[`Unavailable::code`]）。两个后端
//! 都只返回数据与错误种类，不写给用户看的文字。
//!
//! 接口约定：`.scratch-review/linux-focus-capture/接口约定-11-25.md`（定稿后移进 docs/）。

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{CaptureError, DisplayInfo, ScreenRect, WindowInfo};

// 只剩 `PortalProbe` 的版本、能否记住选择、光标几个字段还没人读（只随 Debug 进日志）；
// 那几个字段在 portal 块的文件里，这里先整模块放过，用上后去掉。
#[allow(dead_code)]
pub(crate) mod portal;
pub(crate) mod portal_sources;
pub(crate) mod x11;

#[cfg(test)]
mod tests;

/// 后端能给的来源类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct SourceTypes {
    pub monitor: bool,
    pub window: bool,
}

impl SourceTypes {
    pub(crate) fn any(self) -> bool {
        self.monitor || self.window
    }
}

/// 后端用不了的原因（只进日志与能力描述，不直接给用户看）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Unavailable {
    /// X11：没有 `$DISPLAY`，或者 X 服务器是 XWayland。
    NotX11OrXWayland,
    /// portal：会话总线上没有 `org.freedesktop.portal.ScreenCast`（或版本太低）。
    NoPortal,
    /// 后端在，但一类来源都给不出（portal 的 `AvailableSourceTypes` 为 0）。
    NoSourceTypes,
    Other(String),
}

impl Unavailable {
    /// 线上原因值（能力描述里的 `reason`）。
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotX11OrXWayland => "not_x11",
            Self::NoPortal => "no_portal",
            Self::NoSourceTypes => "no_source_types",
            Self::Other(_) => "backend_failed",
        }
    }
}

/// 选择器怎么选：自己列出来让用户挑，还是交给系统弹框。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Selection {
    List,
    SystemDialog,
}

/// portal 里用户选的是哪一类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PickedKind {
    Monitor,
    Window,
}

/// 选中的后端。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Backend {
    X11 {
        sources: SourceTypes,
        window_offscreen: bool,
    },
    Portal(portal::PortalProbe),
    None(Unavailable),
}

/// 选后端的结果缓存多久：探测要连 X 服务器或问会话总线，而取帧每秒都要知道走哪条路。
const BACKEND_TTL: Duration = Duration::from_secs(30);
/// 真 X11 会话里 X11 探测出错（多半是连接一时断了）时，结果只缓存这么久，好尽快回到 X11。
const DEGRADED_TTL: Duration = Duration::from_secs(3);

/// 缓存的后端与它的过期时刻。
static BACKEND: Mutex<Option<(Instant, Backend)>> = Mutex::new(None);

/// 选后端（纯逻辑，探测结果由调用方给）。X11 优先：它能自己列出目标，体验与 Windows 一致；
/// X11 能用时不去问 portal。真 X11 会话里 X11 后端出错时报它自己的原因，不报 portal 的。
pub(crate) fn choose(
    x11: Result<SourceTypes, Unavailable>,
    window_offscreen: impl FnOnce() -> bool,
    portal: impl FnOnce() -> Result<portal::PortalProbe, Unavailable>,
) -> Backend {
    let x11_failure = match x11 {
        Ok(sources) if sources.any() => {
            return Backend::X11 {
                sources,
                window_offscreen: window_offscreen(),
            };
        }
        Ok(_) => Some(Unavailable::NoSourceTypes),
        Err(Unavailable::NotX11OrXWayland) => None,
        Err(other) => Some(other),
    };
    match portal() {
        Ok(probe) if probe.monitor || probe.window => Backend::Portal(probe),
        Ok(_) => Backend::None(x11_failure.unwrap_or(Unavailable::NoSourceTypes)),
        Err(error) => Backend::None(x11_failure.unwrap_or(error)),
    }
}

/// 同一时刻只让一个调用者去探测（探测不持 [`BACKEND`] 锁）。
static PROBING: Mutex<()> = Mutex::new(());

/// 缓存里的后端与它还新不新鲜。
fn cached() -> Option<(Backend, bool)> {
    let cache = BACKEND.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .as_ref()
        .map(|(expires, backend)| (backend.clone(), Instant::now() < *expires))
}

/// 当前后端（缓存 [`BACKEND_TTL`]）。阻塞：可能连 X 服务器、问会话总线。
/// 探测在锁外做：别人正在探、而缓存里有过期的旧值时，先用旧值，不在这里干等；
/// 没有旧值（刚启动、刚作废）才等这一次探完。
pub(crate) fn backend() -> Backend {
    let stale = match cached() {
        Some((backend, true)) => return backend,
        Some((backend, false)) => Some(backend),
        None => None,
    };
    let _probing = match stale {
        Some(old) => match PROBING.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return old,
        },
        None => PROBING.lock().unwrap_or_else(|e| e.into_inner()),
    };
    // 等锁期间别人可能已经探完。
    if let Some((backend, true)) = cached() {
        return backend;
    }
    let x11 = x11::probe();
    let degraded = matches!(x11, Err(Unavailable::Other(_)));
    let backend = choose(x11, x11::window_capture_offscreen, portal::probe);
    match &backend {
        Backend::None(reason) => tracing::info!(?reason, "linux focus capture unavailable"),
        other => tracing::debug!(backend = ?other, degraded, "linux focus capture backend"),
    }
    let ttl = if degraded { DEGRADED_TTL } else { BACKEND_TTL };
    let entry = Some((Instant::now() + ttl, backend.clone()));
    *BACKEND.lock().unwrap_or_else(|e| e.into_inner()) = entry;
    backend
}

/// 下次重新选后端（取帧报目标没了、用户换了会话等情况后）。
pub(crate) fn invalidate_backend() {
    *BACKEND.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// 给选择器与能力描述用的后端能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LinuxCaps {
    /// 都不能用时为空。
    pub selection: Option<Selection>,
    pub sources: SourceTypes,
    /// 截窗口截的是窗口自己的内容；为 false 时被挡住会截到挡在前面的窗口。
    pub window_offscreen: bool,
    /// 用不了时的原因值。
    pub reason: Option<&'static str>,
}

pub(crate) fn caps_of(backend: &Backend) -> LinuxCaps {
    match backend {
        Backend::X11 {
            sources,
            window_offscreen,
        } => LinuxCaps {
            selection: Some(Selection::List),
            sources: *sources,
            window_offscreen: *window_offscreen,
            reason: None,
        },
        Backend::Portal(probe) => LinuxCaps {
            selection: Some(Selection::SystemDialog),
            sources: SourceTypes {
                monitor: probe.monitor,
                window: probe.window,
            },
            window_offscreen: true,
            reason: None,
        },
        Backend::None(reason) => LinuxCaps {
            selection: None,
            sources: SourceTypes::default(),
            window_offscreen: false,
            reason: Some(reason.code()),
        },
    }
}

pub(crate) fn capabilities() -> LinuxCaps {
    caps_of(&backend())
}

fn x11_active() -> bool {
    matches!(backend(), Backend::X11 { .. })
}

/// 能列出来的目标只在 X11 后端下有；portal 下由系统弹框选，这里为空。
pub(crate) fn list_displays() -> Result<Vec<DisplayInfo>, String> {
    if x11_active() {
        x11::list_displays()
    } else {
        Ok(Vec::new())
    }
}

/// 后端暂时不是 X11 时报 `Failed` 不报 `Gone`：X 连接一时出错、缓存刚好翻面时不该把盯梢
/// 直接停掉，连续失败够次数才停，期间还能回到 X11。目标真没了由 X11 那层自己报 `Gone`。
fn not_x11_now(what: &str) -> CaptureError {
    CaptureError::Failed(format!("the X11 capture backend is not active; cannot capture {what}"))
}

pub(crate) fn capture_display(index: u32) -> Result<image::RgbaImage, CaptureError> {
    if x11_active() {
        x11::capture_display(index)
    } else {
        Err(not_x11_now("displays by index"))
    }
}

pub(crate) fn list_windows(exclude_pid: u32) -> Vec<WindowInfo> {
    if x11_active() {
        x11::list_windows(exclude_pid)
    } else {
        Vec::new()
    }
}

pub(crate) fn capture_window(xid: i64) -> Result<image::RgbaImage, CaptureError> {
    if x11_active() {
        x11::capture_window(xid)
    } else {
        Err(not_x11_now("windows by id"))
    }
}

/// portal 下拿不到别的窗口的位置，为空（盯整屏时自己的窗口不打蒙版）。
pub(crate) fn visible_window_rects(pids: &HashSet<u32>) -> Vec<ScreenRect> {
    if x11_active() {
        x11::visible_window_rects(pids)
    } else {
        Vec::new()
    }
}

pub(crate) fn window_owner_pids(xid: i64) -> Vec<u32> {
    if x11_active() {
        x11::window_owner_pids(xid)
    } else {
        Vec::new()
    }
}
