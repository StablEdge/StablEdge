//! present 之后窗口没被激活时的补救（`single_instance_linux` 的子模块）。
//!
//! - Wayland（#4）：最小化着又没有可用凭证，合成器不会激活。撤掉窗口再显示一次，合成器当新窗口摆放。
//! - X11（12-10 Xorg 实测 #6）：最小化的窗口从托盘叫回时，`deiconify` 和带时间戳的 present 前后脚
//!   发出。mutter 处理激活请求时窗口还没重新映射，`XSetInputFocus` 落空，但它已把这个窗口记成焦点
//!   窗口（`_NET_ACTIVE_WINDOW` 指向它），之后不会自己纠正；真实键盘焦点留在之前的窗口，打字进不来，
//!   点进窗口也不会再切焦点。约一半次数复现。到检查时窗口早已映射，用新的 X 服务器时间再 present
//!   一次，mutter 会重新设置输入焦点（和 Alt+Tab 切走再切回的效果一样）。
//!
//! 补救只做一次；之后仍没激活就挂「请求关注」，窗口被激活时摘掉。

use std::cell::RefCell;
use std::rc::Rc;

use gtk::glib;
use gtk::prelude::*;
use tauri::{Runtime, Window};

use super::{x11_server_time, ATTENTION_CHECK_DELAY, CURRENT_TIME};
use crate::single_instance::LOG_TARGET;

/// present 之后没被激活时的补救办法。
pub(super) enum Retry<R: Runtime> {
    /// Wayland：撤掉窗口再显示一次。
    Remap(Window<R>),
    /// X11：用新的 X 服务器时间再 present 一次。
    Represent,
    /// 不再补救，直接请求关注。
    Attention,
}

impl<R: Runtime> Retry<R> {
    /// 第一次 present 之后用哪种补救：Wayland 撤掉重显，X11 再 present，其它直接请求关注。
    pub(super) fn first(window: &Window<R>, wayland: bool, x11: bool) -> Self {
        if wayland {
            Self::Remap(window.clone())
        } else if x11 {
            Self::Represent
        } else {
            Self::Attention
        }
    }
}

/// 隔一会儿窗口还没被激活（拿不到真实键盘焦点）：按 `retry` 补救一次；不补救时挂上「请求关注」，
/// 窗口被激活时摘掉并断开监听。
pub(super) fn request_attention_unless_active<R: Runtime>(
    gtk_window: gtk::ApplicationWindow,
    retry: Retry<R>,
) {
    let _ = glib::timeout_add_local_once(ATTENTION_CHECK_DELAY, move || {
        if gtk_window.is_active() {
            return;
        }
        match retry {
            Retry::Remap(window) => {
                remap_unactivated(window);
                return;
            }
            Retry::Represent => {
                tracing::info!(target: LOG_TARGET, "window not activated; presenting again");
                gtk_window.present_with_time(x11_server_time(&gtk_window).unwrap_or(CURRENT_TIME));
                request_attention_unless_active::<R>(gtk_window, Retry::Attention);
                return;
            }
            Retry::Attention => {}
        }
        gtk_window.set_urgency_hint(true);
        let handler: Rc<RefCell<Option<glib::SignalHandlerId>>> = Rc::default();
        let slot = Rc::clone(&handler);
        let id = gtk_window.connect_is_active_notify(move |window| {
            if !window.is_active() {
                return;
            }
            window.set_urgency_hint(false);
            if let Some(id) = slot.borrow_mut().take() {
                window.disconnect(id);
            }
        });
        *handler.borrow_mut() = Some(id);
        tracing::info!(target: LOG_TARGET, "window not activated; requested attention");
    });
}

/// Wayland 上 present 没能激活（多半是最小化着又没有可用凭证）：隐藏再显示，让合成器当新窗口
/// 摆放（显示前照 #11 缩小过大的窗口），再 present 一次；还是没激活就请求关注，不再重来。
/// tauri 的窗口操作要经事件循环来回，不能在主线程上等，所以放到阻塞线程里做。
fn remap_unactivated<R: Runtime>(window: Window<R>) {
    tracing::info!(target: LOG_TARGET, label = window.label(), "window not activated; remapping");
    drop(crate::runtime::spawn_blocking(move || {
        let label = window.label();
        if let Err(error) = window.hide() {
            tracing::warn!(target: LOG_TARGET, label, %error, "hide before remap failed");
            return;
        }
        if let Err(error) = crate::commands::window_reshow::show(&window) {
            tracing::warn!(target: LOG_TARGET, label, %error, "show after remap failed");
        }
        let target = window.clone();
        let scheduled = window.run_on_main_thread(move || {
            if let Ok(gtk_window) = target.gtk_window() {
                gtk_window.present_with_time(CURRENT_TIME);
                request_attention_unless_active::<R>(gtk_window, Retry::Attention);
            }
        });
        if let Err(error) = scheduled {
            tracing::warn!(target: LOG_TARGET, label, %error, "schedule present after remap failed");
        }
    }));
}
