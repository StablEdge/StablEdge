//! Linux：把主窗口的子视图放进叠放容器，按坐标摆放。
//!
//! 做法：第一次用到时，用一个 `gtk::Overlay` 替下窗口里的竖排容器，主界面视图作它的底层、竖排
//! 容器作一层透传输入的上层（见 [`install_stack`]）；之后每个子视图建好就从竖排容器挪到
//! `gtk::Overlay` 的更上层。子视图摆在哪由 `get-child-position` 信号回答，这里按登记的 [`Slot`] 填。
//!
//! 只借数据目录用、从不显示的子视图（[`build_hidden`]）不走这条路：它留在竖排容器里、建好就藏起来，
//! 藏起来的部件不占地方，主界面视图不用为它取出来重挂。
//!
//! 这里的函数除 [`build`] / [`build_hidden`] / [`set_bounds`] 外都只在 GTK 主线程上跑（经 Tauri 的
//! `with_webview` / `run_on_main_thread` 进来），登记表因此放在线程局部变量里。

use super::{Slot, LOG_TARGET};
use gtk::glib;
use gtk::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;
use tauri::webview::WebviewBuilder;
use tauri::{Manager, PhysicalPosition, PhysicalSize, Rect, Webview, Window, Wry};

/// 叠放容器的部件名：按它在竖排容器里认出自己建的那个。
const STACK_WIDGET_NAME: &str = "stabledge-webview-stack";
/// `GtkOverlay::get-child-position(widget, allocation) -> gboolean`。
const CHILD_POSITION_SIGNAL: &str = "get-child-position";
const SIGNAL_ARG_WIDGET: usize = 1;
const SIGNAL_ARG_ALLOCATION: usize = 2;

thread_local! {
    /// 已挪进叠放容器的子视图各自摆在哪。部件销毁时摘掉。
    static SLOTS: RefCell<HashMap<gtk::Widget, Slot>> = RefCell::new(HashMap::new());
}

/// 建子视图，并在主线程的同一次回调里挪进叠放容器、落实显隐，中间不画出「排在下方」的一帧。
/// 现在只有网页标签走这里（`visible` 恒为 `true`）；从不显示的子视图走 [`build_hidden`]。
pub(super) fn build(
    window: &Window,
    builder: WebviewBuilder<Wry>,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    visible: bool,
) -> tauri::Result<Webview> {
    let (tx, rx) = std::sync::mpsc::channel();
    let host = window.clone();
    window.run_on_main_thread(move || {
        // 已在主线程：`add_child` 和下面的 `with_webview` 都当场执行，不再排队。
        let built = host.add_child(builder, position, size);
        if let Ok(webview) = &built {
            let rect = Rect {
                position: position.into(),
                size: size.into(),
            };
            adopt(&host, webview, rect, visible);
        }
        let _ = tx.send(built);
    })?;
    rx.recv()
        .map_err(|_| tauri::Error::FailedToReceiveMessage)?
}

/// 建一个从不显示的子视图：在主线程同一次回调里建好就藏起来，中间不画出一帧。不挪进叠放容器、
/// 不碰主界面视图。藏不上就关掉它并报错，不让它留在竖排容器里把主界面挤掉一半。
///
/// 建好即抢焦点要调用方在 builder 上关掉（`focused(false)`）——wry 建好就 `grab_focus`，藏起来也
/// 还不回去。
pub(super) fn build_hidden(
    window: &Window,
    builder: WebviewBuilder<Wry>,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<Webview> {
    let (tx, rx) = std::sync::mpsc::channel();
    let host = window.clone();
    window.run_on_main_thread(move || {
        // 已在主线程：`add_child` 和 `with_webview` 都当场执行，不再排队。
        let built = host
            .add_child(builder, position, size)
            .and_then(|webview| match keep_hidden(&webview) {
                Ok(()) => Ok(webview),
                Err(error) => {
                    let _ = webview.close();
                    Err(error)
                }
            });
        let _ = tx.send(built);
    })?;
    rx.recv()
        .map_err(|_| tauri::Error::FailedToReceiveMessage)?
}

/// 藏起来，并让窗口之后的 `show_all` 跳过它：tao 每次显示窗口都对整个窗口 `show_all`（比如从
/// 托盘拉回来），不设这个的话它会被一起显示出来。
///
/// 在主线程上 `with_webview` 当场执行；运行时找不到这个视图时闭包不会跑、却不报错，所以回来后
/// 确认它真跑过，没跑过按藏不上处理。
fn keep_hidden(webview: &Webview) -> tauri::Result<()> {
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    webview.with_webview(move |platform| {
        let widget: gtk::Widget = platform.inner().upcast();
        widget.set_no_show_all(true);
        widget.hide();
        let _ = done_tx.send(());
    })?;
    if done_rx.try_recv().is_err() {
        tracing::warn!(target: LOG_TARGET, label = webview.label(), "could not hide child view");
        return Err(tauri::Error::FailedToReceiveMessage);
    }
    Ok(())
}

/// 重新摆放。不在主线程时排进事件循环，和随后的 `show` / `hide` 保持先后。
pub(super) fn set_bounds(webview: &Webview, rect: Rect) -> tauri::Result<()> {
    let label = webview.label().to_string();
    webview.with_webview(move |platform| {
        let widget: gtk::Widget = platform.inner().upcast();
        place(&widget, &rect, None, &label);
    })
}

fn adopt(host: &Window, webview: &Webview, rect: Rect, visible: bool) {
    let label = webview.label().to_string();
    // 窗口内容视图（主界面）的标签和窗口同名。
    match host.get_webview(host.label()) {
        Some(content) => {
            let result = content.with_webview(|platform| {
                let widget: gtk::Widget = platform.inner().upcast();
                install_stack(&widget);
            });
            if let Err(error) = result {
                tracing::warn!(target: LOG_TARGET, %error, "reach window content view failed");
            }
        }
        None => {
            tracing::warn!(target: LOG_TARGET, window = host.label(), "window content view missing");
        }
    }
    let placed_label = label.clone();
    let result = webview.with_webview(move |platform| {
        let view = platform.inner();
        super::backdrop::install(&view);
        let widget: gtk::Widget = view.upcast();
        place(&widget, &rect, Some(visible), &placed_label);
    });
    if let Err(error) = result {
        tracing::warn!(target: LOG_TARGET, label = label.as_str(), %error, "reach child view failed");
    }
}

/// 把主界面视图包进叠放容器。已经包过就不动。
///
/// 层级从「窗口 → 竖排容器 → 主界面视图」变成「窗口 → 叠放容器 → 主界面视图（底层）/ 竖排容器 /
/// 各子视图」。主界面视图的祖父必须仍是窗口：tauri-runtime-wry 挂在它上面的无边框缩放处理
/// （`undecorated_resizing.rs` 的 gtk 部分）每次左键按下或触摸都取 `parent().parent()` 并
/// `downcast::<gtk::Window>().unwrap()`，不是窗口就 panic，在 GTK 信号回调里等于整个进程退出。
/// 竖排容器是 tao 的 `default_vbox`，Tauri 之后建的子视图仍先排进它、再由 [`place`] 挪上来，只借数据
/// 目录的隐藏视图一直留在它里面；它自己没有可画的东西，设成透传，不挡底下主界面的鼠标。
fn install_stack(content: &gtk::Widget) {
    let Some(parent) = content.parent() else {
        tracing::warn!(target: LOG_TARGET, "window content view has no parent");
        return;
    };
    if parent.is::<gtk::Overlay>() {
        return;
    }
    let Ok(vbox) = parent.downcast::<gtk::Box>() else {
        tracing::warn!(target: LOG_TARGET, "window content view is not in a GtkBox");
        return;
    };
    let Some(window) = vbox.parent().and_then(|p| p.downcast::<gtk::Window>().ok()) else {
        tracing::warn!(target: LOG_TARGET, "window content box is not the window child");
        return;
    };
    let had_focus = content.has_focus();

    let stack = gtk::Overlay::new();
    stack.set_widget_name(STACK_WIDGET_NAME);
    stack.connect_local(CHILD_POSITION_SIGNAL, false, child_position);
    // 取出来再放：和 wry 自己的 `reparent` 同一个做法，部件会重新实现一次。
    vbox.remove(content);
    window.remove(&vbox);
    stack.add(content);
    stack.add_overlay(&vbox);
    stack.set_overlay_pass_through(&vbox, true);
    window.add(&stack);
    stack.show();
    if had_focus {
        content.grab_focus();
    }
    tracing::info!(target: LOG_TARGET, had_focus, "window content view wrapped in overlay");
}

/// 登记位置；还在竖排容器里的先挪进叠放容器；`visible` 有值时顺手落实显隐。
fn place(widget: &gtk::Widget, rect: &Rect, visible: Option<bool>, label: &str) {
    let Some(stack) = stack_for(widget) else {
        tracing::warn!(target: LOG_TARGET, label, "no overlay to place child view in");
        return;
    };
    let slot = Slot::from_rect(rect, widget.scale_factor());
    let fresh = SLOTS.with(|slots| slots.borrow_mut().insert(widget.clone(), slot).is_none());
    if fresh {
        widget.connect_destroy(forget);
    }
    let stack_widget: &gtk::Widget = stack.upcast_ref();
    let old_parent = widget.parent().filter(|parent| parent != stack_widget);
    if let Some(old_parent) = old_parent.and_then(|p| p.downcast::<gtk::Container>().ok()) {
        old_parent.remove(widget);
        stack.add_overlay(widget);
        tracing::info!(target: LOG_TARGET, label, ?slot, "child view moved into overlay");
    }
    match visible {
        Some(true) => widget.show_all(),
        Some(false) => widget.hide(),
        None => {}
    }
    widget.queue_resize();
}

/// 部件所在窗口的叠放容器：[`install_stack`] 把它直接挂在窗口下。
fn stack_for(widget: &gtk::Widget) -> Option<gtk::Overlay> {
    widget
        .toplevel()?
        .downcast::<gtk::Bin>()
        .ok()?
        .child()?
        .downcast::<gtk::Overlay>()
        .ok()
        .filter(|overlay| overlay.widget_name() == STACK_WIDGET_NAME)
}

fn forget(widget: &gtk::Widget) {
    SLOTS.with(|slots| {
        if let Ok(mut slots) = slots.try_borrow_mut() {
            slots.remove(widget);
        }
    });
}

/// `get-child-position` 的处理：登记过的部件按登记的位置摆并返回 `true`（不再走默认算法）；
/// 没登记的返回 `false`，交给 GTK 默认处理。信号要求必须有布尔返回值。
fn child_position(values: &[glib::Value]) -> Option<glib::Value> {
    Some(fill_allocation(values).is_some().to_value())
}

fn fill_allocation(values: &[glib::Value]) -> Option<()> {
    let widget = values.get(SIGNAL_ARG_WIDGET)?.get::<gtk::Widget>().ok()?;
    let slot = SLOTS.with(|slots| slots.try_borrow().ok()?.get(&widget).copied())?;
    let allocation = values.get(SIGNAL_ARG_ALLOCATION)?;
    // SAFETY: 这个信号的第二个参数登记为 `GDK_TYPE_RECTANGLE | G_SIGNAL_TYPE_STATIC_SCOPE`，
    // 值里放的是发信号一方栈上那个 `GdkRectangle` 的地址（不是副本），发信号期间有效，
    // 约定由处理函数写入结果。gtk-rs 0.18 没有给这个信号生成安全封装（出参不支持）。
    unsafe {
        let raw = glib::gobject_ffi::g_value_get_boxed(allocation.as_ptr())
            .cast::<gtk::gdk::ffi::GdkRectangle>();
        if raw.is_null() {
            return None;
        }
        (*raw).x = slot.x;
        (*raw).y = slot.y;
        (*raw).width = slot.width;
        (*raw).height = slot.height;
    }
    Some(())
}
