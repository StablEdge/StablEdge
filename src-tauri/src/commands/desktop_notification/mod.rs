//! 系统桌面通知（任务完成、需要确认等）。
//!
//! 前端不再直接调 `@tauri-apps/plugin-notification`：该插件在桌面端没有"点击通知"回调。
//! Windows 上直接走 WinRT toast 并挂 `on_activated`：只要应用还活着，点击卡片就把
//! **展示该对话的窗口**拉回前台，事件也只发给它——多窗口下别的窗口不能跟着切对话。
//!
//! 多窗口时同一条流 / 同一件产物可能被几个窗口各自处理、各自来发通知。所以：
//! - 归属窗口由宿主反查（对话所在窗口优先，其次按项目），**不**信任发起调用的窗口；
//! - 带 `dedupe_key` 的通知在 [`crate::notify::dedupe::DEDUPE_TTL`] 内只弹一次；
//! - `background_only` 的通知在归属窗口在前台时不弹（见 [`super::desktop_notification_view`]），
//!   返回 [`DesktopNotifyOutcome::Foreground`] 由前端改走应用内提示，正展示该对话时返回 `Watching`。
//!
//! 通知分两类（[`DesktopNotifyKind`]）：待用户处理的在 Windows 上常驻，纯信息的显示较长时间后收起；
//! 每条按 tag / group 独立，由 [`desktop_notify_retract`] 撤回。toast 见 [`toast`] / `windows_toast`
//! （在 `crate::notify`，与纯终端宿主共用；去重表也在那里）。
//!
//! macOS 走 [`macos`] 的 `UNUserNotificationCenter` + delegate（mac 分支专属，见保护清单 §36）：
//! 点击回调、前台横幅、按 tag 撤回（identifier = tag/group），以及授权查询 / 请求；
//! 没有 .app bundle 的进程（dev）回落到插件。其它平台走 plugin，撤回为空操作。
//! domode 的 `mac-notification-sys`（NSUserNotificationCenter，已弃用）实现与 `mac_registry`
//! 在 mac 分支不采用。
//! 去重之后先过统一闸门（`gate`）；plugin 路径做不出静默和静音，只用改写后的文字。

mod gate;
pub mod os_settings;
pub mod policy;
pub use gate::DesktopNotifyOutcome;
#[cfg(target_os = "macos")]
mod macos;

use super::desktop_notification_view as view;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage::get_thread;
use crate::ipc::constants::events::DESKTOP_NOTIFICATION_ACTIVATED;
use crate::notify::dedupe::claim_dedupe_key;
#[cfg(not(target_os = "macos"))]
use crate::notify::request::NotifyRequest;
pub use crate::notify::request::{DesktopNotifyKind, DesktopNotifyTarget, NotifyTopic};
use crate::notify::toast;
#[cfg(target_os = "windows")]
use crate::notify::windows_toast;
use crate::state::AppState;
use crate::storage::db::open_user_db;
use crate::storage::{window_threads, window_workspaces};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State, Window};

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotifyRequest {
    pub title: String,
    pub body: String,
    /// 点击卡片后要展示的目标；为空时只把发起窗口拉回前台。
    #[serde(default)]
    pub target: Option<DesktopNotifyTarget>,
    /// 同一事件的去重键（如 `stream-done:<stream_id>`）；多个窗口重复上报只弹一次。
    #[serde(default)]
    pub dedupe_key: Option<String>,
    /// 只在归属窗口不在前台（失焦 / 最小化 / 隐藏）时提醒。
    #[serde(default)]
    pub background_only: bool,
    /// 分类；旧调用方不传时按纯信息处理。
    #[serde(default)]
    pub kind: DesktopNotifyKind,
    /// 通知在系统通知中心里的标识（卡片 / 问题 id），撤回时用同一个值；为空时取 `dedupe_key`。
    #[serde(default)]
    pub tag: Option<String>,
    /// 「查看」按钮文案（宿主没有 i18n，由前端按界面语言给出）；只对待处理通知生效。
    #[serde(default)]
    pub view_label: Option<String>,
    /// 「关闭」按钮文案；为空时用系统自带的本地化文案。
    #[serde(default)]
    pub dismiss_label: Option<String>,
    /// 主题（设置里的分类开关）；不传时按 `kind` 推。
    #[serde(default)]
    pub topic: Option<NotifyTopic>,
}

/// 撤回一条已发出的通知：`tag` 与 `target` 须与发送时一致（group 由 target 推出）。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotifyRetractRequest {
    pub tag: String,
    #[serde(default)]
    pub target: Option<DesktopNotifyTarget>,
}

/// `desktop_notification_activated` 事件 payload。
#[derive(Debug, Clone, Serialize)]
struct ActivatedPayload {
    target: DesktopNotifyTarget,
}

fn thread_workspace(user_root: PathBuf, thread_id: &str) -> Option<Option<String>> {
    let conn = open_user_db(&user_root)
        .map_err(|error| tracing::warn!(target: "desktop_notification", %error, "open user.db"))
        .ok()?;
    get_thread(&conn, thread_id)
        .map_err(|error| tracing::warn!(target: "desktop_notification", %error, "get thread"))
        .ok()?
        .map(|thread| thread.workspace_uuid)
}

async fn resolve_owner(
    state: &AppState,
    origin: &str,
    target: Option<&DesktopNotifyTarget>,
) -> String {
    let user_root = state.user_root();
    resolve_owner_with(origin, target, move |thread_id| async move {
        tokio::task::spawn_blocking(move || thread_workspace(user_root, &thread_id))
            .await
            .ok()
            .flatten()
    })
    .await
}

/// 通知归属窗口：对话所在窗口 → 按项目找（`lookup_workspace` 外层 `None` = 查不到）→ 发起窗口；非对话目标归发起窗口。
pub(super) async fn resolve_owner_with<F, Fut>(
    origin: &str,
    target: Option<&DesktopNotifyTarget>,
    lookup_workspace: F,
) -> String
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Option<Option<String>>>,
{
    let Some(DesktopNotifyTarget::Thread { thread_id, .. }) = target else {
        return origin.to_owned();
    };
    if let Some(owner) = window_threads::owner_of(thread_id) {
        return owner;
    }
    lookup_workspace(thread_id.clone())
        .await
        .and_then(|uuid| window_workspaces::window_for_workspace(uuid.as_deref(), origin))
        .unwrap_or_else(|| origin.to_owned())
}

/// 只有对话目标参与「用户是否正看着」的判定；会话目标按无对话处理（只看归属窗口是否在前台）。
fn target_thread(target: Option<&DesktopNotifyTarget>) -> Option<&str> {
    match target? {
        DesktopNotifyTarget::Thread { thread_id, .. } => Some(thread_id.as_str()),
        DesktopNotifyTarget::Conversation { .. } => None,
    }
}

/// Windows toast / macOS delegate 的点击回调。
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn on_activated(app: &AppHandle, owner: &str, target: Option<&DesktopNotifyTarget>) {
    tracing::debug!(target: "desktop_notification", ?target, owner, "toast activated");
    let payload = target.cloned().map(|target| ActivatedPayload { target });
    activate_owner(app, owner, payload);
}

/// 点击回调：先拉回归属窗口，再把 payload 交给它切页（Windows / macOS 共用）。
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn activate_owner<P: Serialize + Clone>(app: &AppHandle, owner: &str, payload: Option<P>) {
    // 按 `Window` 取：主窗口挂着浏览器标签时 `get_webview_window` 是 None。
    let Some(window) = app
        .get_window(owner)
        .or_else(|| crate::commands::window_workspace::last_focused_workspace_window(app))
    else {
        return;
    };
    crate::commands::window_workspace::reveal(&window);
    if let Some(payload) = payload {
        // `emit` 是全窗口广播；只有 `emit_to` + 前端按窗口监听才能只落到这一个窗口。
        if let Err(error) = app.emit_to(
            tauri::EventTarget::webview_window(window.label()),
            DESKTOP_NOTIFICATION_ACTIVATED,
            payload,
        ) {
            tracing::warn!(target: "desktop_notification", %error, "emit activated event failed");
        }
    }
}

/// 发一条系统通知，返回怎么处理的（[`DesktopNotifyOutcome`]：先去重、再看前台、最后过闸门）。
/// 去重在前：前台那次已占了去重键，别的窗口再报同一条得到 `Duplicate`，一条只提醒一次。
/// 弹不出来时返回错误，原因只进日志——通知是 best-effort 辅助通道，不能让任务链因它中断。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notify(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: DesktopNotifyRequest,
) -> CommandResult<DesktopNotifyOutcome> {
    if let Some(key) = request.dedupe_key.as_deref().filter(|key| !key.is_empty()) {
        if !claim_dedupe_key(key, Instant::now()) {
            tracing::debug!(target: "desktop_notification", key, "duplicate notification dropped");
            return Ok(DesktopNotifyOutcome::Duplicate);
        }
    }
    let owner = resolve_owner(&state, window.label(), request.target.as_ref()).await;
    // 不带对话就只看归属窗口在不在前台。
    if request.background_only && view::user_is_watching(&app, &owner, None) {
        let showing = target_thread(request.target.as_ref())
            .is_some_and(|thread| view::user_is_watching(&app, &owner, Some(thread)));
        return Ok(gate::in_front(showing));
    }
    let Some(gated) = gate::gate(&request) else {
        return Ok(DesktopNotifyOutcome::Dropped);
    };
    #[cfg(target_os = "macos")]
    let shown = show(&app, &owner, &gate::rewritten(request, &gated));
    #[cfg(not(target_os = "macos"))]
    let shown = show(&app, &owner, &gated);
    match shown {
        Ok(()) => Ok(gate::shown(&gated)),
        Err(error) => {
            tracing::warn!(target: "desktop_notification", %error, "failed to show notification");
            Err(SerializableError::unavailable(
                "DESKTOP_NOTIFICATION_FAILED",
                error,
            ))
        }
    }
}

/// 卡片已在应用内处理（答完、批完、确认方案）后撤回对应的系统通知。
/// 返回是否撤回了一条；通知不存在（用户已点掉、本就没弹）或其它平台返回 false。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notify_retract(
    app: AppHandle,
    request: DesktopNotifyRetractRequest,
) -> CommandResult<bool> {
    let Some(identity) = toast::toast_identity(Some(&request.tag), request.target.as_ref()) else {
        return Ok(false);
    };
    Ok(retract(&app, &identity))
}

#[cfg(target_os = "windows")]
fn retract(app: &AppHandle, identity: &toast::ToastIdentity) -> bool {
    match windows_toast::remove_toast(&app_user_model_id(app), identity) {
        Ok(()) => true,
        Err(error) => {
            tracing::debug!(target: "desktop_notification", %error, "retract skipped");
            false
        }
    }
}

/// macOS：通知以 tag/group 作 identifier 投递，按同一 identifier 从通知中心删除。
#[cfg(target_os = "macos")]
fn retract(_app: &AppHandle, identity: &toast::ToastIdentity) -> bool {
    macos::available() && macos::retract(identity)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn retract(_: &AppHandle, _: &toast::ToastIdentity) -> bool {
    false
}

/// 系统通知授权状态。
///
/// 引导 UI 靠它决定该做什么：只有 [`Self::NotDetermined`] 还能靠
/// `requestAuthorization` 弹出系统授权框；一旦 [`Self::Denied`]，macOS 就再也不弹了，
/// 只能引导用户自己去系统设置里开。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum NotificationAuthorization {
    NotDetermined,
    Authorized,
    Denied,
    Unsupported,
}

/// 查询系统通知授权状态。不触发授权请求，可安全用于渲染引导入口。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notification_authorization() -> CommandResult<NotificationAuthorization> {
    Ok(authorization().await)
}

/// 请求系统通知授权，返回用户响应后的状态。
///
/// 只在 [`NotificationAuthorization::NotDetermined`] 时有意义：已经 `Denied` 的会原样
/// 返回（系统不再弹框），此时调用方应改为引导用户去系统设置。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notification_request_authorization(
    app: AppHandle,
) -> CommandResult<NotificationAuthorization> {
    Ok(request_authorization(&app).await)
}

/// 系统通知设置面板的深链。macOS 13+ 用 `<pane>-Settings.extension` 形式。
#[cfg(target_os = "macos")]
const NOTIFICATION_SETTINGS_TARGET: &str =
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
#[cfg(not(target_os = "macos"))]
const NOTIFICATION_SETTINGS_TARGET: &str = "ms-settings:notifications";

/// 打开系统的通知设置面板——授权被拒之后唯一的出路。
///
/// 由宿主打开而不是前端调 `shell.open`：`tauri-plugin-shell` 对 JS 侧调用有默认的
/// URL 校验（`^((mailto:\w+)|(tel:\w+)|(https?://\w+)).+`），上面两个 scheme 都不
/// 匹配会被直接拒；而从 Rust 调用不过那道校验。放宽 capability 的 shell scope 也能
/// 解决，但那等于把「打开任意系统设置 URL」交给前端，这里只需要一个固定目标。
#[tauri::command]
#[specta::specta]
pub fn desktop_notification_open_settings() -> CommandResult<()> {
    // 不用 `tauri_plugin_shell::Shell::open`（自 2.1.0 起废弃）；domode 0.4.6 起全仓只能经
    // `security::system_open` 调系统打开（守卫测试 `only_system_open_calls_the_open_crate`）。
    crate::security::system_open::open_settings_link(NOTIFICATION_SETTINGS_TARGET).map_err(|error| {
        tracing::warn!(
            target: "desktop_notification",
            %error,
            "failed to open notification settings"
        );
        SerializableError::unavailable("NOTIFICATION_SETTINGS_OPEN_FAILED", error.to_string())
    })
}

#[cfg(target_os = "macos")]
async fn authorization() -> NotificationAuthorization {
    macos::authorization().await
}

#[cfg(target_os = "macos")]
async fn request_authorization(app: &AppHandle) -> NotificationAuthorization {
    macos::request_authorization(app).await
}

/// 非 macOS：没有「请求授权」这一步。
///
/// Windows 的 WinRT toast 不需要授权，系统设置里那个开关也不对应用暴露查询接口；
/// `tauri-plugin-notification` 的桌面端同理。查不到就明说查不到，不假装已授权——
/// 否则引导 UI 会在 Windows 上显示一个永远无法满足的「去开启通知」。
#[cfg(not(target_os = "macos"))]
async fn authorization() -> NotificationAuthorization {
    NotificationAuthorization::Unsupported
}

#[cfg(not(target_os = "macos"))]
async fn request_authorization(_app: &AppHandle) -> NotificationAuthorization {
    NotificationAuthorization::Unsupported
}

/// Windows toast 的 AppUserModelID。
///
/// 安装版：NSIS 给开始菜单快捷方式写了 `System.AppUserModel.ID = identifier`，
/// 用它系统才会显示应用名和图标，应用未运行时点卡片也能通过快捷方式把应用拉起来
/// （随后由单实例插件聚焦）。
/// dev（`target/debug`）：没有登记过的 AUMID 系统不会显示 toast，与 plugin 一致
/// 借用 PowerShell 的 AUMID；点击回调依然在本进程触发，聚焦逻辑照常。
#[cfg(target_os = "windows")]
fn app_user_model_id(app: &AppHandle) -> String {
    if tauri::is_dev() {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    }
}

#[cfg(target_os = "windows")]
fn show(app: &AppHandle, owner: &str, request: &NotifyRequest) -> Result<(), String> {
    let spec = toast::build_toast(request);
    let handle = app.clone();
    let owner = owner.to_owned();
    let target = request.target.clone();
    windows_toast::show_toast(&app_user_model_id(app), &spec, move || {
        on_activated(&handle, &owner, target.as_ref());
    })
    .map_err(|error| error.to_string())
}

/// macOS：优先走 `UNUserNotificationCenter`（可拿点击、可按 tag 撤回）；没有 .app bundle 的
/// 进程用不了它，回落到插件。
#[cfg(target_os = "macos")]
fn show(app: &AppHandle, owner: &str, request: &DesktopNotifyRequest) -> Result<(), String> {
    if macos::available() {
        return macos::show(app, owner, request);
    }
    tracing::debug!(
        target: "desktop_notification",
        "no app bundle; falling back to plugin notification without click callback"
    );
    show_via_plugin(app, &request.title, &request.body)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn show(app: &AppHandle, _owner: &str, request: &NotifyRequest) -> Result<(), String> {
    show_via_plugin(app, &request.title, &request.body)
}

/// `tauri-plugin-notification` 路径：能显示卡片，但桌面端拿不到点击回调。
#[cfg(not(target_os = "windows"))]
fn show_via_plugin(app: &AppHandle, title: &str, body: &str) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
