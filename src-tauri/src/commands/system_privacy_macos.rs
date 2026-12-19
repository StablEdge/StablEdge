//! `system_privacy` 的 macOS 实现（TCC 查询 / 请求、系统设置深链）。
//!
//! 0.4.6 合并时从 `system_privacy.rs` 拆出（mac 分支，保护清单 §62）：domode 的 loc 门禁
//! 按运行代码行数 ≥ 500 判超限，整块 mac 实现搬到这里，父文件只留命令与跨平台类型。

use super::{SystemPrivacyKind, SystemPrivacyState, SystemPrivacyStatus};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFString};
use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::Mutex;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// `AEDesc`（Carbon AE）：描述类型 + 数据句柄。
#[repr(C)]
struct AeDesc {
    descriptor_type: u32,
    data_handle: *mut c_void,
}

#[link(name = "CoreServices", kind = "framework")]
extern "C" {
    fn AECreateDesc(type_code: u32, data: *const c_void, size: isize, result: *mut AeDesc) -> i16;
    fn AEDisposeDesc(desc: *mut AeDesc) -> i16;
    fn AEDeterminePermissionToAutomateTarget(
        target: *const AeDesc,
        event_class: u32,
        event_id: u32,
        ask_user_if_needed: u8,
    ) -> i32;
}

const TYPE_APPLICATION_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
const TYPE_WILD_CARD: u32 = u32::from_be_bytes(*b"****");
const ERR_AE_EVENT_NOT_PERMITTED: i32 = -1743;
const ERR_AE_EVENT_WOULD_REQUIRE_USER_CONSENT: i32 = -1744;
const PROC_NOT_FOUND: i32 = -600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AutomationAnswer {
    Granted,
    Denied,
    NotDetermined,
    NotRunning,
}

/// 询问能否向 `bundle_id` 发 Apple Events。`ask=true` 且未作答时弹系统框并阻塞到用户作答
/// （不能在主线程调用）。
pub(super) fn automation_answer(bundle_id: &str, ask: bool) -> AutomationAnswer {
    let mut desc = AeDesc { descriptor_type: 0, data_handle: std::ptr::null_mut() };
    // SAFETY: data 指向 bundle_id 的 UTF-8 字节，长度精确；AECreateDesc 会拷贝。
    let created = unsafe {
        AECreateDesc(
            TYPE_APPLICATION_BUNDLE_ID,
            bundle_id.as_ptr().cast(),
            bundle_id.len() as isize,
            &mut desc,
        )
    };
    if created != 0 {
        return AutomationAnswer::NotRunning;
    }
    // SAFETY: desc 刚由 AECreateDesc 初始化，用完即释放。
    let status = unsafe {
        let s = AEDeterminePermissionToAutomateTarget(&desc, TYPE_WILD_CARD, TYPE_WILD_CARD, u8::from(ask));
        AEDisposeDesc(&mut desc);
        s
    };
    match status {
        0 => AutomationAnswer::Granted,
        ERR_AE_EVENT_NOT_PERMITTED => AutomationAnswer::Denied,
        ERR_AE_EVENT_WOULD_REQUIRE_USER_CONSENT => AutomationAnswer::NotDetermined,
        PROC_NOT_FOUND => AutomationAnswer::NotRunning,
        other => {
            tracing::debug!(bundle_id, status = other, "AEDeterminePermissionToAutomateTarget");
            AutomationAnswer::NotRunning
        }
    }
}

/// 汇总各浏览器：都没在运行 → Unavailable；任一拒绝或未作答 → NotGranted；否则 Granted。
fn automation_state(ask: bool) -> SystemPrivacyState {
    let mut any_running = false;
    let mut all_granted = true;
    for dialect in crate::agent_browser::system_browser::macos::DIALECTS {
        match automation_answer(dialect.bundle_id, ask) {
            AutomationAnswer::NotRunning => {}
            AutomationAnswer::Granted => any_running = true,
            AutomationAnswer::Denied | AutomationAnswer::NotDetermined => {
                any_running = true;
                all_granted = false;
            }
        }
    }
    match (any_running, all_granted) {
        (false, _) => SystemPrivacyState::Unavailable,
        (true, true) => SystemPrivacyState::Granted,
        (true, false) => SystemPrivacyState::NotGranted,
    }
}

/// 不弹框的受保护文件只有完全磁盘访问授权后才能打开；只 open，不读内容。
fn full_disk_access_state() -> SystemPrivacyState {
    let Some(home) = dirs::home_dir() else {
        return SystemPrivacyState::Unknown;
    };
    let probe = home.join("Library/Application Support/com.apple.TCC/TCC.db");
    match std::fs::File::open(&probe) {
        Ok(_) => SystemPrivacyState::Granted,
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            SystemPrivacyState::NotGranted
        }
        Err(_) => SystemPrivacyState::Unknown,
    }
}

/// 文件夹 / iCloud 云盘请求结果（查询接口拿不到，只能记下请求时的结果）。
static FILES_RESULT: Mutex<Option<SystemPrivacyState>> = Mutex::new(None);
static ICLOUD_RESULT: Mutex<Option<SystemPrivacyState>> = Mutex::new(None);

fn remembered(slot: &Mutex<Option<SystemPrivacyState>>) -> Option<SystemPrivacyState> {
    *slot.lock().unwrap_or_else(|e| e.into_inner())
}

fn remember(slot: &Mutex<Option<SystemPrivacyState>>, state: SystemPrivacyState) {
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(state);
}

/// 逐个列目录：未作答的由系统弹框（阻塞到用户作答），任一被拒即 NotGranted。
fn list_dirs(dirs: &[PathBuf]) -> SystemPrivacyState {
    let denied = dirs.iter().any(|dir| {
        matches!(std::fs::read_dir(dir), Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied)
    });
    state(!denied)
}

/// 列一次桌面 / 文稿 / 下载。
fn request_files() -> SystemPrivacyState {
    let Some(home) = dirs::home_dir() else {
        return SystemPrivacyState::Unknown;
    };
    let dirs: Vec<PathBuf> =
        ["Desktop", "Documents", "Downloads"].iter().map(|d| home.join(d)).collect();
    list_dirs(&dirs)
}

fn icloud_drive_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join("Library/Mobile Documents/com~apple~CloudDocs"))
}

/// 没开 iCloud 云盘（目录不存在）→ Unavailable；请求过 → 请求结果；否则 Unknown。
fn icloud_drive_state() -> SystemPrivacyState {
    match icloud_drive_dir() {
        Some(dir) if dir.exists() => {
            remembered(&ICLOUD_RESULT).unwrap_or(SystemPrivacyState::Unknown)
        }
        _ => SystemPrivacyState::Unavailable,
    }
}

fn request_icloud_drive() -> SystemPrivacyState {
    match icloud_drive_dir() {
        Some(dir) if dir.exists() => list_dirs(&[dir]),
        _ => SystemPrivacyState::Unavailable,
    }
}

/// `kAXTrustedCheckOptionPrompt` 的值；按值构造免去链接 extern 常量。
const AX_PROMPT_KEY: &str = "AXTrustedCheckOptionPrompt";

fn state(granted: bool) -> SystemPrivacyState {
    if granted {
        SystemPrivacyState::Granted
    } else {
        SystemPrivacyState::NotGranted
    }
}

pub fn status() -> SystemPrivacyStatus {
    // SAFETY: 无参数的只读 TCC 查询。
    let (accessibility, screen) =
        unsafe { (AXIsProcessTrusted() != 0, CGPreflightScreenCaptureAccess()) };
    SystemPrivacyStatus {
        accessibility: state(accessibility),
        screen_recording: state(screen || screen_capture_granted_in_fresh_process()),
        files: remembered(&FILES_RESULT).unwrap_or(SystemPrivacyState::Unknown),
        automation: automation_state(false),
        full_disk_access: full_disk_access_state(),
        icloud_drive: icloud_drive_state(),
        photos: super::apps::state(SystemPrivacyKind::Photos),
        calendar: super::apps::state(SystemPrivacyKind::Calendar),
        reminders: super::apps::state(SystemPrivacyKind::Reminders),
        contacts: super::apps::state(SystemPrivacyKind::Contacts),
        notes: super::apps::state(SystemPrivacyKind::Notes),
        mail: super::apps::state(SystemPrivacyKind::Mail),
        finder: super::apps::state(SystemPrivacyKind::Finder),
        microphone: crate::commands::voice_input::mic_permission::current_privacy_state(),
    }
}

/// 屏幕录制授权按进程缓存：本进程启动后才授予的话，`CGPreflightScreenCaptureAccess`
/// 会一直返回 false，系统设置也因此要求「退出并重新打开」。子进程的 TCC 负责进程
/// 仍是本应用，起一个新进程查一次就能拿到最新结果，用户选「稍后」也不受影响。
fn screen_capture_granted_in_fresh_process() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    std::process::Command::new(exe)
        .arg(super::SCREEN_CAPTURE_PROBE_ARG)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub fn probe_screen_capture() -> bool {
    // SAFETY: 无参数的只读 TCC 查询。
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// 请求一项权限；最新状态由调用方再查 [`status`]。
pub fn request(kind: SystemPrivacyKind) {
    match kind {
        SystemPrivacyKind::Files => remember(&FILES_RESULT, request_files()),
        SystemPrivacyKind::ICloudDrive => remember(&ICLOUD_RESULT, request_icloud_drive()),
        SystemPrivacyKind::Photos
        | SystemPrivacyKind::Calendar
        | SystemPrivacyKind::Reminders
        | SystemPrivacyKind::Contacts
        | SystemPrivacyKind::Notes
        | SystemPrivacyKind::Mail
        | SystemPrivacyKind::Finder => super::apps::request(kind),
        SystemPrivacyKind::Automation => {
            automation_state(true);
        }
        // 没有系统框；前端直接打开设置。
        SystemPrivacyKind::FullDiskAccess => {}
        // 未决定时弹框并等作答；已拒绝时系统框不会再弹，改为打开设置。
        SystemPrivacyKind::Microphone => {
            crate::commands::voice_input::mic_permission::request_for_settings();
        }
        SystemPrivacyKind::Accessibility => {
            let key = CFString::from_static_str(AX_PROMPT_KEY);
            let options = CFDictionary::from_slices(&[&*key], &[CFBoolean::new(true)]);
            let options: *const CFDictionary<CFString, CFBoolean> = &*options;
            // SAFETY: options 在调用期间由 `CFRetained` 持有。
            unsafe { AXIsProcessTrustedWithOptions(options.cast()) };
        }
        SystemPrivacyKind::ScreenRecording => {
            // SAFETY: 无参数；只在 TCC 里还没有本应用记录时弹框，之后静默返回。
            // 弹框时也立即返回 false，所以这里不能据此打开设置面板（会抢在系统框
            // 之前、列表里还没有本应用）；是否需要转去设置由前端按窗口焦点判断。
            unsafe { CGRequestScreenCaptureAccess() };
        }
    }
}

pub fn settings_url(kind: SystemPrivacyKind) -> Option<&'static str> {
    Some(match kind {
        SystemPrivacyKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        SystemPrivacyKind::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        SystemPrivacyKind::Files | SystemPrivacyKind::ICloudDrive => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"
        }
        SystemPrivacyKind::Automation
        | SystemPrivacyKind::Photos
        | SystemPrivacyKind::Calendar
        | SystemPrivacyKind::Reminders
        | SystemPrivacyKind::Contacts
        | SystemPrivacyKind::Notes
        | SystemPrivacyKind::Mail
        | SystemPrivacyKind::Finder => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
        }
        SystemPrivacyKind::FullDiskAccess => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
        }
        SystemPrivacyKind::Microphone => {
            crate::commands::voice_input::mic_permission::SETTINGS_URL
        }
    })
}
