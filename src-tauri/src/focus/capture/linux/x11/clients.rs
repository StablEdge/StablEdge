//! 顶层应用窗口：列出来让用户挑、给蒙版用的位置、所属进程。
//!
//! 列表来自窗口管理器维护的 EWMH `_NET_CLIENT_LIST_STACKING`（自下而上，倒过来让最上面的在前），
//! 没有就用 `_NET_CLIENT_LIST`。里面是客户窗口（应用自己建的那扇），重排父窗口的窗口管理器会再套一层
//! 框架窗口（标题栏、边框），框架才是根窗口的直接子窗口。

use std::collections::HashSet;

use xcb::{x, Xid, XidNew};

use super::conn::Session;
use super::pixels::Area;
use super::props;
use crate::focus::capture::{ScreenRect, WindowInfo};

/// `_NET_WM_DESKTOP` 里表示"所有工作区"的值。
const ALL_DESKTOPS: u32 = 0xFFFF_FFFF;
/// ICCCM `WM_STATE` 的 IconicState。
const ICONIC_STATE: u32 = 3;

pub(super) fn window_from_xid(xid: i64) -> Option<x::Window> {
    u32::try_from(xid).ok().filter(|id| *id != 0).map(x::Window::new)
}

/// 客户窗口，最上面的在前。
pub(super) fn client_windows(session: &Session) -> Vec<x::Window> {
    let atoms = &session.atoms;
    let mut ids = props::u32s(&session.conn, session.root, atoms.client_list_stacking);
    if ids.is_empty() {
        ids = props::u32s(&session.conn, session.root, atoms.client_list);
    }
    ids.into_iter().rev().filter(|id| *id != 0).map(x::Window::new).collect()
}

pub(super) fn wm_pid(session: &Session, window: x::Window) -> u32 {
    props::u32_first(&session.conn, window, session.atoms.wm_pid).unwrap_or(0)
}

fn has_atom(list: &[u32], atom: x::Atom) -> bool {
    !atom.is_none() && list.contains(&atom.resource_id())
}

/// 桌面背景窗、面板（`_NET_WM_WINDOW_TYPE_DESKTOP` / `_DOCK`）：不是应用窗口。
fn is_desktop_or_dock(session: &Session, window: x::Window) -> bool {
    let atoms = &session.atoms;
    let types = props::u32s(&session.conn, window, atoms.wm_window_type);
    has_atom(&types, atoms.wm_type_dock) || has_atom(&types, atoms.wm_type_desktop)
}

/// 最小化：`_NET_WM_STATE` 含 `_NET_WM_STATE_HIDDEN`，或者 ICCCM `WM_STATE` 是 Iconic。
pub(super) fn is_minimized(session: &Session, window: x::Window) -> bool {
    let atoms = &session.atoms;
    let states = props::u32s(&session.conn, window, atoms.wm_state);
    has_atom(&states, atoms.wm_state_hidden)
        || props::u32_first(&session.conn, window, atoms.icccm_state) == Some(ICONIC_STATE)
}

pub(super) fn attributes(
    session: &Session,
    window: x::Window,
) -> Result<x::GetWindowAttributesReply, xcb::Error> {
    session
        .conn
        .wait_for_reply(session.conn.send_request(&x::GetWindowAttributes { window }))
}

pub(super) fn geometry(session: &Session, window: x::Window) -> Result<x::GetGeometryReply, xcb::Error> {
    session.conn.wait_for_reply(session.conn.send_request(&x::GetGeometry {
        drawable: x::Drawable::Window(window),
    }))
}

/// 窗口所在的顶层窗口（根窗口的直接子窗口：有框架时是框架，没有就是它自己）。
pub(super) fn top_level(session: &Session, window: x::Window) -> Result<x::Window, xcb::Error> {
    let mut current = window;
    for _ in 0..64 {
        let tree = session
            .conn
            .wait_for_reply(session.conn.send_request(&x::QueryTree { window: current }))?;
        let parent = tree.parent();
        if parent.is_none() || parent == session.root {
            return Ok(current);
        }
        current = parent;
    }
    Ok(current)
}

/// 窗口内容区（不含边框）左上角在根窗口上的位置。
pub(super) fn root_origin(session: &Session, window: x::Window) -> Result<(i32, i32), xcb::Error> {
    let reply = session.conn.wait_for_reply(session.conn.send_request(&x::TranslateCoordinates {
        src_window: window,
        dst_window: session.root,
        src_x: 0,
        src_y: 0,
    }))?;
    Ok((i32::from(reply.dst_x()), i32::from(reply.dst_y())))
}

/// 顶层窗口（含标题栏和边框）在根窗口上的矩形。
fn frame_area(session: &Session, window: x::Window) -> Option<Area> {
    let frame = top_level(session, window).ok()?;
    let g = geometry(session, frame).ok()?;
    let border = u32::from(g.border_width()) * 2;
    Some(Area {
        x: i32::from(g.x()),
        y: i32::from(g.y()),
        width: u32::from(g.width()) + border,
        height: u32::from(g.height()) + border,
    })
    .filter(|a| a.width > 0 && a.height > 0)
}

fn to_screen_rect(area: &Area) -> ScreenRect {
    ScreenRect {
        left: area.x,
        top: area.y,
        right: area.right() as i32,
        bottom: area.bottom() as i32,
    }
}

fn title(session: &Session, window: x::Window) -> String {
    let net = props::text(&props::bytes(&session.conn, window, session.atoms.wm_name));
    if !net.is_empty() {
        return net;
    }
    props::text(&props::bytes(&session.conn, window, x::ATOM_WM_NAME))
}

/// 这扇客户窗口是不是用户会去切换的那种应用窗口；是就给出它的信息。
fn classify(
    session: &Session,
    window: x::Window,
    exclude_pid: u32,
    current_desktop: Option<u32>,
) -> Option<WindowInfo> {
    let conn = &session.conn;
    let atoms = &session.atoms;
    if is_desktop_or_dock(session, window) {
        return None;
    }
    let states = props::u32s(conn, window, atoms.wm_state);
    if has_atom(&states, atoms.wm_state_skip_taskbar) {
        return None;
    }
    // 有主窗口的是对话框、工具条；它们跟着主窗口走，锁定主窗口就够了（与 Windows 的 owner 规则一致）。
    if props::u32_first(conn, window, x::ATOM_WM_TRANSIENT_FOR).is_some_and(|owner| owner != 0) {
        return None;
    }
    // 别的工作区上的窗口用户看不到，与 Windows 上不列其它虚拟桌面的窗口一致。
    let desktop = props::u32_first(conn, window, atoms.wm_desktop);
    if let (Some(current), Some(desktop)) = (current_desktop, desktop) {
        if desktop != current && desktop != ALL_DESKTOPS {
            return None;
        }
    }
    let title = title(session, window);
    if title.is_empty() {
        return None;
    }
    let pid = wm_pid(session, window);
    if pid != 0 && props::is_same_or_descendant(pid, exclude_pid) {
        return None;
    }
    let g = geometry(session, window).ok()?;
    if g.width() == 0 || g.height() == 0 {
        return None;
    }
    let process_name = props::process_comm(pid).unwrap_or_else(|| {
        props::wm_class_name(&props::bytes(conn, window, x::ATOM_WM_CLASS))
    });
    Some(WindowInfo {
        hwnd: i64::from(window.resource_id()),
        title,
        process_name,
        pid,
        width: i32::from(g.width()),
        height: i32::from(g.height()),
        minimized: has_atom(&states, atoms.wm_state_hidden)
            || props::u32_first(conn, window, atoms.icccm_state) == Some(ICONIC_STATE),
    })
}

pub(super) fn list(session: &Session, exclude_pid: u32) -> Vec<WindowInfo> {
    let current_desktop =
        props::u32_first(&session.conn, session.root, session.atoms.current_desktop);
    client_windows(session)
        .into_iter()
        .filter_map(|window| classify(session, window, exclude_pid, current_desktop))
        .collect()
}

/// 这些进程可见的窗口矩形：EWMH 列表里已映射、没最小化的客户窗口（取框架矩形），加上根窗口下
/// 属于这些进程的 override-redirect 弹层（菜单、提示框，它们不进 EWMH 列表）。
/// 桌面背景窗与面板不算：父链上偏偶带上桌面外壳进程时，不至于把整块屏蒲掉。
pub(super) fn visible_rects(session: &Session, pids: &HashSet<u32>) -> Vec<ScreenRect> {
    let mut found = Vec::new();
    for window in client_windows(session) {
        if !pids.contains(&wm_pid(session, window))
            || is_minimized(session, window)
            || is_desktop_or_dock(session, window)
        {
            continue;
        }
        let viewable = attributes(session, window).is_ok_and(|a| a.map_state() == x::MapState::Viewable);
        if let Some(area) = viewable.then(|| frame_area(session, window)).flatten() {
            found.push(to_screen_rect(&area));
        }
    }
    found.extend(popup_rects(session, pids));
    found
}

fn popup_rects(session: &Session, pids: &HashSet<u32>) -> Vec<ScreenRect> {
    let conn = &session.conn;
    let Ok(tree) = conn.wait_for_reply(conn.send_request(&x::QueryTree { window: session.root }))
    else {
        return Vec::new();
    };
    // 根窗口下可能有上百扇，先一次把属性请求全发出去再收，省往返。
    let cookies: Vec<_> = tree
        .children()
        .iter()
        .map(|child| (*child, conn.send_request(&x::GetWindowAttributes { window: *child })))
        .collect();
    let popups: Vec<x::Window> = cookies
        .into_iter()
        .filter_map(|(child, cookie)| {
            let attrs = conn.wait_for_reply(cookie).ok()?;
            (attrs.override_redirect() && attrs.map_state() == x::MapState::Viewable).then_some(child)
        })
        .collect();
    popups
        .into_iter()
        .filter(|popup| pids.contains(&wm_pid(session, *popup)))
        .filter_map(|popup| frame_area(session, popup))
        .map(|area| to_screen_rect(&area))
        .collect()
}

/// 往上找归属窗口、沿所有者链往上，各最多走几层。
const MAX_OWNER_DEPTH: usize = 16;

/// 给的可能是应用窗口里面的子窗口（终端的 `$WINDOWID` 有的是里层的绘制窗口）：沿父窗口
/// 往上找第一扇带 `_NET_WM_PID` 的；最远到客户窗口（窗口管理器打了 ICCCM `WM_STATE` 的那扇）
/// 为止，不走进窗口管理器的框架（框架上的进程号是窗口管理器的）。都没有就用给的那扇。
fn owning_client(session: &Session, window: x::Window) -> x::Window {
    let conn = &session.conn;
    let mut current = window;
    for _ in 0..MAX_OWNER_DEPTH {
        let is_client = props::u32_first(conn, current, session.atoms.icccm_state).is_some();
        if wm_pid(session, current) != 0 || is_client {
            return current;
        }
        let Ok(tree) = conn.wait_for_reply(conn.send_request(&x::QueryTree { window: current }))
        else {
            return window;
        };
        let parent = tree.parent();
        if parent.is_none() || parent == session.root {
            return window;
        }
        current = parent;
    }
    window
}

/// 窗口所属客户窗口（见 [`owning_client`]）的 `_NET_WM_PID`，再沿 `WM_TRANSIENT_FOR` 往上收各层的，
/// 去重、不含 0。
pub(super) fn owner_pids(session: &Session, window: x::Window) -> Vec<u32> {
    if attributes(session, window).is_err() {
        return Vec::new();
    }
    let window = owning_client(session, window);
    let mut pids = Vec::new();
    let mut seen = vec![window];
    let mut current = window;
    for _ in 0..MAX_OWNER_DEPTH {
        let pid = wm_pid(session, current);
        if pid != 0 && !pids.contains(&pid) {
            pids.push(pid);
        }
        let Some(owner) = props::u32_first(&session.conn, current, x::ATOM_WM_TRANSIENT_FOR)
            .filter(|id| *id != 0)
            .map(x::Window::new)
        else {
            break;
        };
        if owner == session.root || seen.contains(&owner) {
            break;
        }
        seen.push(owner);
        current = owner;
    }
    pids
}
