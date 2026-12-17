//! macOS 通知中心的发送、点击回调与撤回。
//!
//! 发送走 `mac-notification-sys`（tauri-plugin-notification 在 macOS 上的同一底层，基于
//! `NSUserNotificationCenter`），因为只有它能拿到点击回调：设了按钮或 `wait_for_click` 后
//! `send()` 会**阻塞**到用户点了卡片 / 按钮、关掉或被系统收起，所以每条通知各开一个线程等，
//! 互不干扰（每条在库里有自己的 UUID 与等待条目）。
//!
//! - 常驻：横幅 / 提醒样式由 `Info.plist` 的 `NSUserNotificationAlertStyle = alert` 给默认值，
//!   用户可在系统设置里改；「查看」「关闭」按钮只在提醒样式下显示。
//! - 点击：卡片本体或「查看」→ 拉回归属窗口并发 `desktop_notification_activated`，payload 里的
//!   target 是发送时序列化的原值（见 [`super::mac_registry`]）；「关闭」不触发。
//! - 撤回：库生成的 identifier 拿不到，按 [`super::mac_registry`] 记下的内容 + 位次在已投递列表里
//!   找到那条删掉；删掉后库的轮询会把等待线程放行。
#![allow(deprecated)] // NSUserNotification 系列已标 deprecated；UNUserNotificationCenter 迁移 0.4.6 再评估。

use super::mac_registry::{
    pick_delivered, request_identity, stored_target, MacRegistry, NoticeContent, RetractPlan,
    StoredActivatedPayload,
};
use super::toast::ToastIdentity;
use super::{DesktopNotifyKind, DesktopNotifyRequest};
use mac_notification_sys::{MainButton, Notification, NotificationResponse};
use objc2_foundation::{NSUserNotification, NSUserNotificationCenter};
use std::sync::{Mutex, Once};
use tauri::{AppHandle, Manager};

static REGISTRY: Mutex<MacRegistry> = Mutex::new(MacRegistry::new());
static APPLICATION_SET: Once = Once::new();

const NOTIFY_THREAD_NAME: &str = "desktop-notify-mac";
/// dev 下没有 .app 包，借用终端的 bundle id 才能显示（与 tauri-plugin-notification 一致）。
const DEV_BUNDLE_ID: &str = "com.apple.Terminal";

fn registry() -> std::sync::MutexGuard<'static, MacRegistry> {
    REGISTRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 不设的话库会用 AppleScript 找一个叫 `use_default` 的应用，找不到时退到 Finder 的身份。
/// 库内也是一次性设置；tauri-plugin-notification 先设过时返回 AlreadySet，忽略即可。
fn ensure_application(app: &AppHandle) {
    APPLICATION_SET.call_once(|| {
        let bundle = if tauri::is_dev() {
            DEV_BUNDLE_ID.to_owned()
        } else {
            app.config().identifier.clone()
        };
        if let Err(error) = mac_notification_sys::set_application(&bundle) {
            tracing::debug!(target: "desktop_notification", %error, "set_application skipped");
        }
    });
}

fn non_blank(label: Option<&str>) -> Option<&str> {
    label.map(str::trim).filter(|label| !label.is_empty())
}

pub(super) fn show(
    app: &AppHandle,
    owner: &str,
    request: &DesktopNotifyRequest,
) -> Result<(), String> {
    ensure_application(app);
    let content = NoticeContent {
        title: request.title.clone(),
        body: request.body.clone(),
    };
    let (seq, replaced) = registry().register(request_identity(request), content.clone());
    if let Some(plan) = replaced {
        remove_on_main_thread(app, plan);
    }
    let handle = app.clone();
    let owner = owner.to_owned();
    let target = stored_target(request.target.as_ref());
    let kind = request.kind;
    let view = non_blank(request.view_label.as_deref()).map(str::to_owned);
    let dismiss = non_blank(request.dismiss_label.as_deref()).map(str::to_owned);
    std::thread::Builder::new()
        .name(NOTIFY_THREAD_NAME.to_owned())
        .spawn(move || {
            let mut notification = Notification::new();
            notification
                .title(&content.title)
                .message(&content.body)
                .wait_for_click(true);
            if kind == DesktopNotifyKind::ActionRequired {
                if let Some(view) = view.as_deref() {
                    notification.main_button(MainButton::SingleAction(view));
                }
                if let Some(dismiss) = dismiss.as_deref() {
                    notification.close_button(dismiss);
                }
            }
            let response = notification.send();
            registry().finish(seq);
            match response {
                Ok(NotificationResponse::Click | NotificationResponse::ActionButton(_)) => {
                    activate(&handle, &owner, target);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(target: "desktop_notification", %error, "mac notification failed");
                }
            }
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// 与 Windows 的 `on_activated` 同一套：拉回归属窗口，再只对它发事件。
fn activate(app: &AppHandle, owner: &str, target: Option<serde_json::Value>) {
    tracing::debug!(target: "desktop_notification", ?target, owner, "mac notification activated");
    super::activate_owner(
        app,
        owner,
        target.map(|target| StoredActivatedPayload { target }),
    );
}

pub(super) fn retract(app: &AppHandle, identity: &ToastIdentity) -> bool {
    let Some(plan) = registry().take(identity) else {
        return false;
    };
    remove_on_main_thread(app, plan);
    true
}

/// 通知中心的回调都在主线程上，删除也放到主线程，避免与库的轮询交错。
fn remove_on_main_thread(app: &AppHandle, plan: RetractPlan) {
    if let Err(error) = app.run_on_main_thread(move || remove_delivered(&plan)) {
        tracing::debug!(target: "desktop_notification", %error, "retract dispatch failed");
    }
}

/// 库发送时空副标题不设、正文原样设，所以标题与正文都按原文比对。
fn same_content(notification: &NSUserNotification, content: &NoticeContent) -> bool {
    let title = notification.title().map(|text| text.to_string());
    let body = notification.informativeText().map(|text| text.to_string());
    title.as_deref() == Some(content.title.as_str())
        && body.as_deref().unwrap_or_default() == content.body
}

fn remove_delivered(plan: &RetractPlan) {
    let center = NSUserNotificationCenter::defaultUserNotificationCenter();
    let mut matches: Vec<(f64, _)> = center
        .deliveredNotifications()
        .iter()
        .filter(|notification| same_content(notification, &plan.content))
        .map(|notification| {
            let delivered_at = notification
                .actualDeliveryDate()
                .map_or(f64::MAX, |date| date.timeIntervalSince1970());
            (delivered_at, notification)
        })
        .collect();
    matches.sort_by(|left, right| left.0.total_cmp(&right.0));
    if let Some(index) = pick_delivered(plan.rank, matches.len()) {
        center.removeDeliveredNotification(&matches[index].1);
    }
}
