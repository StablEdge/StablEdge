//! Linux：无边框工作区窗口拖四边四角改大小。
//!
//! 上游（tauri-runtime-wry 主视图上的按下、tao 窗口上的光标）在 Wayland 实机上拖不动、光标被 WebKit
//! 盖住，网页标签子视图上什么都不挂。这里给工作区窗口本身、主界面视图和网页标签子视图各接一个
//! `event` 信号处理（GTK 先发 `event`、没人拦才发具体信号，所以排在 WebKit 和上游前面）：
//! - 悬停在热区里换缩放光标并拦下这次移动（不拦 WebKit 会把光标改回去），离开时还原；
//! - 热区里按下左键就让窗口管理器开始缩放（X11 `_NET_WM_MOVERESIZE`、Wayland
//!   `xdg_toplevel.resize`，GDK 按这次按下的隐式抓取处理），这次按下页面收不到；
//! - 最大化、全屏、不可缩放（岛形态）或有系统边框时不管；任一键按住时不换光标、不拦事件。
//!
//! 插件窗口不挂：插件可能自己画透明外边或阴影，真实窗口边不一定是它看得见的边，边框由插件
//! 自己管（`startResizeDragging` + CSS 光标），宿主不往插件窗口里加任何东西。

use std::cell::RefCell;
use std::rc::Rc;

use gtk::gdk;
use gtk::glib::Propagation;
use gtk::prelude::*;
use tauri::{Runtime, Webview};

use crate::ipc::constants::windows::{is_workspace_window, BROWSER_TAB_PREFIX};

mod geometry;

use geometry::{edge_at, Edge, Grip};

const PLUGIN_NAME: &str = "linux-edge-resize";
const LOG_TARGET: &str = "stabledge::linux_edge_resize";

const PRIMARY_BUTTON: u32 = 1;

/// 工作区窗口的 WebView 建好时挂上处理。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_webview_ready(|webview| {
            if wants_edge_resize(webview.label()) {
                attach_to(&webview);
            }
        })
        .build()
}

/// 工作区窗口的主界面视图，和挂在窗口里的网页标签子视图（它可能盖住窗口边）。
fn wants_edge_resize(label: &str) -> bool {
    is_workspace_window(label) || label.starts_with(BROWSER_TAB_PREFIX)
}

fn attach_to<R: Runtime>(webview: &Webview<R>) {
    let main = is_workspace_window(webview.label());
    let scheduled = webview.with_webview(move |platform| {
        let view: gtk::Widget = platform.inner().upcast();
        // 视图没盖到的外圈（若有）事件落在窗口上：主视图（每窗口一个）顺带给窗口挂同一处理；`hit` 只认部件自己的 GDK 窗口。
        if let Some(window) = view.toplevel().filter(|w| main && w.is::<gtk::Window>()) {
            attach_handler(&window);
        }
        attach_handler(&view);
    });
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, webview = webview.label(), %error, "attach edge resize failed");
    }
}

fn attach_handler(widget: &gtk::Widget) {
    widget.add_events(gdk::EventMask::POINTER_MOTION_MASK | gdk::EventMask::BUTTON_PRESS_MASK);
    let hover = Rc::new(RefCell::new(None));
    widget.connect_event(move |widget, event| on_event(widget, event, &hover));
}

/// 正在显示的缩放光标：设在哪个 GDK 窗口上、原来是什么光标、对应哪条边。
struct CursorOverride {
    target: gdk::Window,
    previous: Option<gdk::Cursor>,
    edge: Edge,
    shown: gdk::Cursor,
}

type Hover = RefCell<Option<CursorOverride>>;

fn on_event(view: &gtk::Widget, event: &gdk::Event, hover: &Hover) -> Propagation {
    match event.event_type() {
        gdk::EventType::MotionNotify => on_motion(view, event, hover),
        gdk::EventType::ButtonPress
        | gdk::EventType::DoubleButtonPress
        | gdk::EventType::TripleButtonPress => on_press(view, event),
        gdk::EventType::LeaveNotify => {
            restore_cursor(hover);
            Propagation::Proceed
        }
        _ => Propagation::Proceed,
    }
}

fn on_motion(view: &gtk::Widget, event: &gdk::Event, hover: &Hover) -> Propagation {
    let held = event.state().is_some_and(buttons_held);
    let under = if held { None } else { hit(view, event, false) };
    match (under, event.window()) {
        (Some(under), Some(target)) => {
            show_cursor(hover, &target, under.edge);
            Propagation::Stop
        }
        _ => {
            restore_cursor(hover);
            Propagation::Proceed
        }
    }
}

/// 热区里的左键按下都拦下；只有第一下开始缩放，双击、三击的后续按下不再交给页面。
fn on_press(view: &gtk::Widget, event: &gdk::Event) -> Propagation {
    if event.button() != Some(PRIMARY_BUTTON) {
        return Propagation::Proceed;
    }
    let first = event.event_type() == gdk::EventType::ButtonPress;
    let Some(hit) = hit(view, event, first) else {
        return Propagation::Proceed;
    };
    if first {
        let (root_x, root_y) = hit.root;
        tracing::debug!(target: LOG_TARGET, edge = ?hit.edge, root_x, root_y, time = event.time(), "begin_resize_drag");
        hit.window.begin_resize_drag(
            hit.edge.parts().0,
            PRIMARY_BUTTON as i32,
            root_x.round() as i32,
            root_y.round() as i32,
            event.time(),
        );
    }
    Propagation::Stop
}

fn buttons_held(state: gdk::ModifierType) -> bool {
    state.intersects(
        gdk::ModifierType::BUTTON1_MASK
            | gdk::ModifierType::BUTTON2_MASK
            | gdk::ModifierType::BUTTON3_MASK
            | gdk::ModifierType::BUTTON4_MASK
            | gdk::ModifierType::BUTTON5_MASK,
    )
}

struct Hit {
    window: gtk::Window,
    edge: Edge,
    root: (f64, f64),
}

/// 事件落在所在窗口的哪个热区；窗口此刻不该由我们缩放时为 `None`。
///
/// 不用根坐标换算：Wayland 上 GDK 拿不到窗口的全局位置。事件坐标相对视图自己的 GDK 窗口（WebKit
/// 视图只有这一个），用 `translate_coordinates` 换到顶层窗口；根坐标只交给 `begin_resize_drag`。
///
/// `trace`（只在单击按下时为真）时每步判断打 debug 日志，`RUST_LOG=stabledge::linux_edge_resize=debug` 打开。
fn hit(view: &gtk::Widget, event: &gdk::Event, trace: bool) -> Option<Hit> {
    let miss = |reason: &'static str| -> Option<Hit> {
        if trace {
            tracing::debug!(target: LOG_TARGET, reason, "edge press passed to page");
        }
        None
    };
    let Some(window) = view
        .toplevel()
        .and_then(|w| w.downcast::<gtk::Window>().ok())
    else {
        return miss("no toplevel window");
    };
    let Some(surface) = window.window() else {
        return miss("toplevel not realized");
    };
    let (decorated, resizable) = (window.is_decorated(), window.is_resizable());
    let state = surface.state();
    let (width, height) = (window.allocated_width(), window.allocated_height());
    let own_window = event.window() == view.window();
    if trace {
        let (coords, root) = (event.coords(), event.root_coords());
        tracing::debug!(target: LOG_TARGET, widget = view.type_().name(), decorated, resizable, ?state, width, height, own_window, ?coords, ?root, "edge press");
    }
    if decorated || !resizable {
        return miss("decorated or not resizable");
    }
    if state.intersects(gdk::WindowState::MAXIMIZED | gdk::WindowState::FULLSCREEN) {
        return miss("maximized or fullscreen");
    }
    if !own_window {
        return miss("event from another gdk window");
    }
    let Some((x, y)) = event.coords() else {
        return miss("no event coords");
    };
    let Some((x, y)) = view.translate_coordinates(&window, x.floor() as i32, y.floor() as i32)
    else {
        return miss("translate_coordinates failed");
    };
    let grip = Grip::for_scale(surface.scale_factor());
    let edge = edge_at(x.into(), y.into(), width.into(), height.into(), grip);
    if trace {
        tracing::debug!(target: LOG_TARGET, x, y, ?edge, ?grip, "edge press hit test");
    }
    let Some(edge) = edge else {
        return miss("outside grip");
    };
    let Some(root) = event.root_coords() else {
        return miss("no root coords");
    };
    Some(Hit { window, edge, root })
}

/// 记下原来的光标再换上缩放光标。WebKit 设光标是异步的，迟到的一次可能盖掉我们的：
/// 这时把它最新设的当作「原来的」重新盖回去，还原时才是页面此刻该有的光标。
fn show_cursor(hover: &Hover, target: &gdk::Window, edge: Edge) {
    let Ok(mut hover) = hover.try_borrow_mut() else {
        return;
    };
    let current = target.cursor();
    let still_ours = hover
        .as_ref()
        .is_some_and(|o| &o.target == target && current.as_ref() == Some(&o.shown));
    if still_ours && hover.as_ref().is_some_and(|o| o.edge == edge) {
        return;
    }
    let Some(cursor) = gdk::Cursor::from_name(&target.display(), edge.parts().1) else {
        return;
    };
    let previous = match hover.take() {
        Some(o) if still_ours => o.previous,
        Some(o) if &o.target == target => current,
        Some(o) => {
            o.target.set_cursor(o.previous.as_ref());
            current
        }
        None => current,
    };
    target.set_cursor(Some(&cursor));
    *hover = Some(CursorOverride {
        target: target.clone(),
        previous,
        edge,
        shown: cursor,
    });
}

fn restore_cursor(hover: &Hover) {
    if let Some(shown) = hover.try_borrow_mut().ok().and_then(|mut h| h.take()) {
        shown.target.set_cursor(shown.previous.as_ref());
    }
}

#[cfg(test)]
#[path = "linux_edge_resize_tests.rs"]
mod tests;
