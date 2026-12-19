//! 截一扇窗口的画面（客户区，不含标题栏和边框，与窗口列表里的宽高一致）。
//!
//! - 有合成器在跑时：用 Composite 的 `NameWindowPixmap` 拿到顶层窗口（框架）的离屏 pixmap，按客户窗口
//!   在框架里的偏移截出客户区。窗口被别的窗口挡住、一部分拖出屏幕都截得全。
//! - 没有合成器（或者离屏那条路失败了）：退回到在根窗口上按窗口当前位置截，被挡住的部分会截成挡在
//!   前面的窗口，屏幕外的部分补黑。上层用 `window_capture_offscreen()` 知道是哪种。
//!
//! 每帧尺寸固定为窗口当前客户区大小；窗口改了大小，帧也跟着变。

use xcb::{composite, x};

use super::conn::Session;
use super::displays;
use super::grab::{self, GrabError};
use super::pixels::{self, Area};
use super::clients;
use crate::focus::capture::CaptureError;

fn to_capture_error(error: GrabError) -> CaptureError {
    if error.gone {
        CaptureError::Gone("window closed".to_owned())
    } else {
        CaptureError::Failed(error.reason)
    }
}

fn xcb_error(context: &str, error: &xcb::Error) -> CaptureError {
    to_capture_error(GrabError::from_xcb(context, error))
}

pub(super) fn capture(session: &Session, window: x::Window) -> Result<image::RgbaImage, CaptureError> {
    // 先问属性：窗口没了在这里就是 BadWindow → Gone。
    let attrs = clients::attributes(session, window).map_err(|e| xcb_error("GetWindowAttributes", &e))?;
    if clients::is_minimized(session, window) || attrs.map_state() != x::MapState::Viewable {
        return Err(CaptureError::Hidden);
    }
    let g = clients::geometry(session, window).map_err(|e| xcb_error("GetGeometry", &e))?;
    if g.width() == 0 || g.height() == 0 {
        return Err(CaptureError::Hidden);
    }
    let (width, height) = (u32::from(g.width()), u32::from(g.height()));
    if u64::from(width) * u64::from(height) > pixels::MAX_PIXELS {
        return Err(CaptureError::Failed(format!("window too large: {width}x{height}")));
    }
    if session.window_offscreen() {
        match offscreen(session, window, width, height) {
            Ok(image) => return Ok(image),
            // 框架或 pixmap 查不到不一定是窗口没了（窗口管理器可能正在换框架），以客户窗口本身为准。
            Err(error) if error.gone && clients::attributes(session, window).is_err() => {
                return Err(to_capture_error(error));
            }
            Err(error) => {
                tracing::debug!(reason = %error.reason, "focus x11 offscreen window capture failed, using the screen area");
            }
        }
    }
    on_screen(session, window, width, height)
}

/// Composite：截框架的离屏 pixmap 里客户区那一块。
fn offscreen(
    session: &Session,
    window: x::Window,
    width: u32,
    height: u32,
) -> Result<image::RgbaImage, GrabError> {
    let conn = &session.conn;
    let frame = clients::top_level(session, window).map_err(|e| GrabError::from_xcb("QueryTree", &e))?;
    let frame_attrs =
        clients::attributes(session, frame).map_err(|e| GrabError::from_xcb("GetWindowAttributes", &e))?;
    let frame_geometry =
        clients::geometry(session, frame).map_err(|e| GrabError::from_xcb("GetGeometry", &e))?;
    let (dx, dy) = if frame == window {
        (0, 0)
    } else {
        let reply = conn
            .wait_for_reply(conn.send_request(&x::TranslateCoordinates {
                src_window: window,
                dst_window: frame,
                src_x: 0,
                src_y: 0,
            }))
            .map_err(|e| GrabError::from_xcb("TranslateCoordinates", &e))?;
        (i32::from(reply.dst_x()), i32::from(reply.dst_y()))
    };
    // pixmap 含窗口边框：内容区从 (border, border) 开始。
    let border = i32::from(frame_geometry.border_width());
    let pixmap_area = Area {
        x: 0,
        y: 0,
        width: u32::from(frame_geometry.width()) + 2 * border as u32,
        height: u32::from(frame_geometry.height()) + 2 * border as u32,
    };
    let want = Area { x: border + dx, y: border + dy, width, height };
    let part = want
        .intersect(&pixmap_area)
        .ok_or_else(|| GrabError::other(format!("client {want:?} outside frame pixmap {pixmap_area:?}")))?;

    let pixmap: x::Pixmap = conn.generate_id();
    // 没被重定向的窗口（没有合成器、或者合成器不管这扇）这里是 BadMatch，由调用方退回截屏幕区域。
    conn.send_and_check_request(&composite::NameWindowPixmap { window: frame, pixmap })
        .map_err(|e| GrabError::from_xcb("NameWindowPixmap", &xcb::Error::Protocol(e)))?;
    let grabbed = grab::get_image(session, x::Drawable::Pixmap(pixmap), &part, frame_attrs.visual());
    if let Err(error) = conn.send_and_check_request(&x::FreePixmap { pixmap }) {
        tracing::debug!(?error, "focus x11 FreePixmap failed");
    }
    let image = grabbed?;
    Ok(if part == want {
        image
    } else {
        pixels::place_on_canvas(&want, &part, &image)
    })
}

/// 退路：在根窗口上按窗口当前位置截。
fn on_screen(
    session: &Session,
    window: x::Window,
    width: u32,
    height: u32,
) -> Result<image::RgbaImage, CaptureError> {
    let (left, top) =
        clients::root_origin(session, window).map_err(|e| xcb_error("TranslateCoordinates", &e))?;
    let want = Area { x: left, y: top, width, height };
    let root = displays::root_area(session).map_err(CaptureError::Failed)?;
    // 整扇窗都在屏幕外：映射着但看不到，当作暂时没有画面。
    let part = want.intersect(&root).ok_or(CaptureError::Hidden)?;
    let drawable = x::Drawable::Window(session.root);
    let image = grab::get_image_shm(session, drawable, &part, session.root_depth)
        .unwrap_or_else(|| grab::get_image(session, drawable, &part, session.root_visual))
        .map_err(|error| CaptureError::Failed(error.reason))?;
    Ok(if part == want {
        image
    } else {
        pixels::place_on_canvas(&want, &part, &image)
    })
}
