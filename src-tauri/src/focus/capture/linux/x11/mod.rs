//! X11 后端：EWMH 列窗口、RandR 列显示器、GetImage / MIT-SHM 取帧（有合成器时用 Composite 截窗口
//! 自己的离屏 pixmap，被挡住也截得全）。接口约定见 `.scratch-review/linux-focus-capture/接口约定-11-25.md` 2.2。
//!
//! - 连接进程内共用一条（`conn`），断了下次调用自动重连；所有请求的错误各自返回，不会走 Xlib 的
//!   全局错误处理器。
//! - `hwnd` 放 X 窗口号；窗口没了是 `Gone`，最小化或没映射是 `Hidden`，其余 `Failed`。
//! - 错误字符串只进日志，不给用户看。
//! - 只链接 libxcb.so：xcb 1.7 的 randr / composite / shm 扩展在 Rust 里自己定义，不链接扩展库。

mod conn;
mod displays;
mod grab;
mod pixels;
/// 进程表放在 `focus::capture::procfs`（纯终端宿主的自激排除也用，不随本后端门控）。
pub(crate) use crate::focus::capture::procfs;
mod props;
#[cfg(test)]
mod tests;
mod window_capture;
// 不叫 windows：免得和 windows crate 同名。
mod clients;

use std::collections::HashSet;

use super::{SourceTypes, Unavailable};
use crate::focus::capture::{CaptureError, DisplayInfo, ScreenRect, WindowInfo};

/// 连得上 `$DISPLAY` 且不是 XWayland 才算能用；不截帧、不弹框。
/// 窗口这一类还要求窗口管理器给出 EWMH 的客户窗口列表。
pub(crate) fn probe() -> Result<SourceTypes, Unavailable> {
    // 没有 `$DISPLAY`、XWayland（由 `conn::session` 判出来并放掉连接）报不是 X11；
    // 有 `$DISPLAY` 却连不上算一时出错（`Other`），选后端那层只短缓存、尽快重试。
    let session = conn::session().map_err(|reason| {
        if conn::not_x11_session() {
            tracing::debug!(%reason, "focus x11 backend unavailable");
            Unavailable::NotX11OrXWayland
        } else {
            tracing::info!(%reason, "focus x11 backend failed");
            Unavailable::Other(reason)
        }
    })?;
    let atoms = &session.atoms;
    Ok(SourceTypes {
        monitor: true,
        window: !(atoms.client_list_stacking == xcb::x::ATOM_NONE
            && atoms.client_list == xcb::x::ATOM_NONE),
    })
}

/// RandR 的活动显示器，序号稳定；`index` 就是 [`capture_display`] 的参数。
/// 坐标、尺寸是根窗口上的像素；X11 没有逐屏缩放，`scale_factor` 都是 `Xft.dpi / 96`。
pub(crate) fn list_displays() -> Result<Vec<DisplayInfo>, String> {
    let session = conn::session()?;
    let monitors = displays::monitors(&session)?;
    let scale_factor = displays::scale_factor(&session);
    Ok(monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| DisplayInfo {
            index: index as u32,
            x: monitor.area.x,
            y: monitor.area.y,
            width: monitor.area.width,
            height: monitor.area.height,
            scale_factor,
            primary: monitor.primary,
        })
        .collect())
}

/// 截第 `index` 块屏的整屏画面。序号越界（屏拔了）是 `Gone`，其余失败是 `Failed`。
pub(crate) fn capture_display(index: u32) -> Result<image::RgbaImage, CaptureError> {
    let session = conn::session().map_err(CaptureError::Failed)?;
    let monitors = displays::monitors(&session).map_err(CaptureError::Failed)?;
    let Some(monitor) = monitors.get(index as usize) else {
        return Err(CaptureError::Gone(format!(
            "no display {index} ({} available)",
            monitors.len()
        )));
    };
    displays::capture(&session, monitor).map_err(|e| CaptureError::Failed(e.reason))
}

/// 可以锁定的顶层窗口，最上面的在前（`_NET_CLIENT_LIST_STACKING` 倒序）。
/// 不列：`exclude_pid` 及其子进程的窗口、DOCK / DESKTOP 类型、`SKIP_TASKBAR`、有 `WM_TRANSIENT_FOR`
/// 的对话框、别的工作区上的、标题为空的、零尺寸的。宽高是客户区，`minimized` 看
/// `_NET_WM_STATE_HIDDEN` 或 ICCCM Iconic。连不上返回空表。
pub(crate) fn list_windows(exclude_pid: u32) -> Vec<WindowInfo> {
    match conn::session() {
        Ok(session) => clients::list(&session, exclude_pid),
        Err(reason) => {
            tracing::warn!(%reason, "focus x11 list windows failed");
            Vec::new()
        }
    }
}

/// 截窗口客户区。窗口关了是 `Gone`；最小化、没映射、整扇在屏幕外（没合成器时）是 `Hidden`；
/// 其余 `Failed`。有合成器时截离屏内容（被挡住也对），否则截根窗口上那块区域。
pub(crate) fn capture_window(xid: i64) -> Result<image::RgbaImage, CaptureError> {
    let window = clients::window_from_xid(xid)
        .ok_or_else(|| CaptureError::Gone(format!("invalid window id {xid}")))?;
    let session = conn::session().map_err(CaptureError::Failed)?;
    window_capture::capture(&session, window)
}

/// 截窗口能不能截到窗口自己的内容：有 Composite ≥ 0.2、不是 XWayland、而且现在有合成器在跑
/// （`_NET_WM_CM_S<屏号>` 有主人）。为 false 时截窗口退回到截根窗口上的那块区域，被挡住就会截到
/// 挡在前面的窗口。合成器可能中途开关，每次调用现查（一次往返）。
pub(crate) fn window_capture_offscreen() -> bool {
    conn::session().is_ok_and(|session| session.window_offscreen())
}

/// 这些进程可见、没最小化的顶层窗口在根窗口上的矩形（盯显示器时当蒙版）。
pub(crate) fn visible_window_rects(pids: &HashSet<u32>) -> Vec<ScreenRect> {
    if pids.is_empty() {
        return Vec::new();
    }
    match conn::session() {
        Ok(session) => clients::visible_rects(&session, pids),
        Err(reason) => {
            tracing::warn!(%reason, "focus x11 visible window rects failed");
            Vec::new()
        }
    }
}

/// 窗口的 `_NET_WM_PID`，加上 `WM_TRANSIENT_FOR` 链上各窗口的（去重、不含 0）。
pub(crate) fn window_owner_pids(xid: i64) -> Vec<u32> {
    let Some(window) = clients::window_from_xid(xid) else {
        return Vec::new();
    };
    conn::session().map_or_else(|_| Vec::new(), |session| clients::owner_pids(&session, window))
}
