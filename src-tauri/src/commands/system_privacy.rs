//! 本电脑模式在 macOS 上需要的系统隐私权限。
//!
//! 产品层的「本电脑模式」授权只让 Worker 跳出 Seatbelt 沙箱；要模拟键鼠、读其它
//! 应用的控件树、截屏，macOS 还要求**系统层**的两项 TCC 授权：
//!
//! - 辅助功能（Accessibility）：`CGEventPost` 注入输入、`AXUIElement` 读写控件树；
//! - 屏幕录制（Screen Recording）：ScreenCaptureKit 截屏、读取其它应用的窗口标题。
//!
//! Worker 及其拉起的原生宿主都是本应用的子进程，TCC 按「负责进程」归属，授权记在
//! StablEdge 名下，所以由宿主在本进程查询 / 请求即可，系统弹框与设置列表里显示的
//! 也是 StablEdge。两项都没有「查询是否被拒」的公开接口，只能区分已授权 / 未授权。
//!
//! 屏幕录制授予后，正在运行的进程里 `CGPreflightScreenCaptureAccess` 可能仍返回
//! false，直到应用重启；引导 UI 需提示用户重启。Windows 没有对应的系统开关，统一
//! 返回 [`SystemPrivacyState::Unsupported`]。
//!
//! 0.4.5 起全量授权向导（`features/mac-permissions`，保护清单 §36）另外用到三项：
//!
//! - 文件夹（桌面 / 文稿 / 下载）：没有「不弹框查询」的公开接口，状态始终是 `Unknown`；
//!   请求 = 实际列一次目录，未作答时由系统弹框并阻塞到用户作答，已作答的不再弹。
//! - 自动化（Apple Events → 正在运行的浏览器）：`AEDeterminePermissionToAutomateTarget`，
//!   查询不弹框；一个浏览器都没开时是 `Unavailable`（系统框弹不出来）。
//! - 完全磁盘访问：无系统框，只能引导去设置；状态按能否打开受保护的 TCC 库文件判断
//!   （只 open，不读内容）。
//!
//! 文件夹与自动化请求会阻塞到用户作答，命令改为 async 并在 `spawn_blocking` 里执行。
//!
//! 0.4.5 重出包时再加：
//!
//! - iCloud 云盘：与文件夹同法（列一次 `~/Library/Mobile Documents/com~apple~CloudDocs`），
//!   没开 iCloud 云盘时是 `Unavailable`。
//! - 可选「让 Agent 操作这些 App」：照片 / 日历 / 提醒事项 / 通讯录 / 备忘录 / 邮件 / 访达的
//!   自动化授权（Agent 走 AppleScript 操作它们），见 [`apps`]。
//!
//! 文件夹与 iCloud 云盘的请求结果记在进程内（[`platform::status`] 之后都返回真实结果）。
//!
//! 麦克风（语音输入，可选）：`AVCaptureDevice` 查询 / 请求，实现在
//! `voice_input::mic_permission`（听写开麦前也走它）。未决定 / 拒绝 / 受限都是 `NotGranted`；
//! 请求时未决定弹系统框并等作答，已拒绝则直接打开系统设置的麦克风面板。

use crate::commands::error::{CommandResult, SerializableError};
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SystemPrivacyKind {
    Accessibility,
    ScreenRecording,
    /// 桌面 / 文稿 / 下载文件夹。
    Files,
    /// Apple Events 控制正在运行的浏览器（读取「当前页」）。
    Automation,
    /// 完全磁盘访问（可选）。
    FullDiskAccess,
    /// iCloud 云盘文件夹。
    #[serde(rename = "icloud_drive")]
    ICloudDrive,
    /// 以下为可选的 App 自动化（Apple Events → 系统自带 App）。
    Photos,
    Calendar,
    Reminders,
    Contacts,
    Notes,
    Mail,
    Finder,
    /// 麦克风（语音输入，可选）。
    Microphone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SystemPrivacyState {
    Granted,
    NotGranted,
    Unsupported,
    /// 不弹框就查不到（文件夹）。
    Unknown,
    /// 暂时无法判断也无法请求（自动化：没有正在运行的浏览器）。
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
pub struct SystemPrivacyStatus {
    pub accessibility: SystemPrivacyState,
    pub screen_recording: SystemPrivacyState,
    pub files: SystemPrivacyState,
    pub automation: SystemPrivacyState,
    pub full_disk_access: SystemPrivacyState,
    pub icloud_drive: SystemPrivacyState,
    pub photos: SystemPrivacyState,
    pub calendar: SystemPrivacyState,
    pub reminders: SystemPrivacyState,
    pub contacts: SystemPrivacyState,
    pub notes: SystemPrivacyState,
    pub mail: SystemPrivacyState,
    pub finder: SystemPrivacyState,
    pub microphone: SystemPrivacyState,
}

#[cfg(not(target_os = "macos"))]
impl SystemPrivacyStatus {
    /// 全部为同一状态（Windows 用 `Unsupported`）。
    pub const fn uniform(state: SystemPrivacyState) -> Self {
        Self {
            accessibility: state,
            screen_recording: state,
            files: state,
            automation: state,
            full_disk_access: state,
            icloud_drive: state,
            photos: state,
            calendar: state,
            reminders: state,
            contacts: state,
            notes: state,
            mail: state,
            finder: state,
            microphone: state,
        }
    }
}

#[cfg(target_os = "macos")]
#[path = "system_privacy_apps.rs"]
mod apps;

/// 主程序以此参数启动时只查一次屏幕录制授权并以退出码返回（0 = 已授权）。
pub const SCREEN_CAPTURE_PROBE_ARG: &str = "--probe-screen-capture";

/// [`SCREEN_CAPTURE_PROBE_ARG`] 子进程入口。
pub fn screen_capture_probe_exit_code() -> i32 {
    #[cfg(target_os = "macos")]
    {
        if platform::probe_screen_capture() {
            0
        } else {
            1
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        1
    }
}

/// 查询系统权限。不触发任何系统弹框，可安全用于渲染引导入口。
#[tauri::command]
#[specta::specta]
pub async fn system_privacy_status() -> CommandResult<SystemPrivacyStatus> {
    blocking(platform::status).await
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|error| {
        SerializableError::unavailable("SYSTEM_PRIVACY_QUERY_FAILED", error.to_string())
    })
}

/// 请求某项系统权限并返回最新状态。
///
/// 辅助功能：系统弹框引导用户去设置里勾选（每次未授权时调用都会弹）。屏幕录制：
/// 只有第一次会弹框并把应用加入设置列表，之后调用不再弹，调用方应改为
/// [`system_privacy_open_settings`]。两者都不会等用户操作完成，返回的是调用当下的状态。
/// 文件夹 / iCloud 云盘 / 自动化：等用户作答后返回；文件夹与 iCloud 云盘的结果记在进程内。
/// App 自动化：App 没在运行时先在后台隐藏启动再问，问完（已授权时）再让它退出。
/// 完全磁盘访问没有系统框，调用方应直接打开设置。
#[tauri::command]
#[specta::specta]
pub async fn system_privacy_request(kind: SystemPrivacyKind) -> CommandResult<SystemPrivacyStatus> {
    blocking(move || {
        platform::request(kind);
        platform::status()
    })
    .await
}

/// 打开系统设置里对应的隐私面板。
///
/// 与 `desktop_notification_open_settings` 同理由宿主打开：`tauri-plugin-shell` 的 JS
/// 侧 URL 校验不放行 `x-apple.systempreferences:`。
#[tauri::command]
#[specta::specta]
pub fn system_privacy_open_settings(kind: SystemPrivacyKind) -> CommandResult<()> {
    let Some(target) = platform::settings_url(kind) else {
        return Err(SerializableError::unavailable(
            "SYSTEM_PRIVACY_UNSUPPORTED",
            "system privacy settings are only available on macOS",
        ));
    };
    crate::security::system_open::open_settings_link(target).map_err(|error| {
        tracing::warn!(%error, "failed to open privacy settings");
        SerializableError::unavailable("SYSTEM_PRIVACY_SETTINGS_OPEN_FAILED", error.to_string())
    })
}

#[cfg(target_os = "macos")]
#[path = "system_privacy_macos.rs"]
mod platform;

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{SystemPrivacyKind, SystemPrivacyState, SystemPrivacyStatus};

    pub fn status() -> SystemPrivacyStatus {
        SystemPrivacyStatus::uniform(SystemPrivacyState::Unsupported)
    }

    pub fn request(_kind: SystemPrivacyKind) {}

    pub fn settings_url(_kind: SystemPrivacyKind) -> Option<&'static str> {
        None
    }
}
