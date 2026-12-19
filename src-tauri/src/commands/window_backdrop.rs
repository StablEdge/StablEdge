//! 主窗口系统背板应用与诊断。
//!
//! Win10 专版始终清除背板，保留标题栏明暗同步和系统环境诊断。
//! 入口收 [`tauri::Window`]，内嵌浏览器挂载后主窗口不再是单 WebviewWindow。

use super::window_backdrop_style::REASON_STYLE_SOLID;
#[cfg(target_os = "windows")]
use super::window_backdrop_style::{plan_backdrop, BackdropPlan};
use serde::Serialize;
use tauri::Window;

const EFFECT_NONE: &str = "none";
const REASON_SUPPRESSED: &str = "suppressed";
const REASON_DISABLED: &str = "disabled";

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowBackdropStatus {
    /// 磨砂在当前环境下**可见**：原生 API 应用成功且系统没有关闭透明效果。
    /// `false` 时前端必须切到实色兜底——窗口本身是 `transparent: true`，半透明层
    /// 在没有系统模糊的情况下就是直接透出桌面。
    pub applied: bool,
    /// `acrylic` / `mica` / `vibrancy` / `none`。
    pub effect: String,
    /// 稳定诊断码：`suppressed` / `style_solid` / `transparency_disabled` /
    /// `high_contrast` / `remote_session` / `unsupported` / `apply_failed`。
    pub reason: Option<String>,
    pub windows_build: Option<u32>,
    pub transparency_enabled: Option<bool>,
    pub high_contrast: Option<bool>,
    pub remote_session: Option<bool>,
    /// 原生 API 失败摘要；只含 HRESULT / 库错误，不含用户数据。
    pub detail: Option<String>,
}

impl WindowBackdropStatus {
    fn applied(effect: &str) -> Self {
        Self {
            applied: true,
            effect: effect.to_owned(),
            reason: None,
            windows_build: None,
            transparency_enabled: None,
            high_contrast: None,
            remote_session: None,
            detail: None,
        }
    }

    fn unavailable(reason: &str, detail: Option<String>) -> Self {
        Self {
            applied: false,
            effect: EFFECT_NONE.to_owned(),
            reason: Some(reason.to_owned()),
            windows_build: None,
            transparency_enabled: None,
            high_contrast: None,
            remote_session: None,
            detail,
        }
    }

    /// 系统前提只降级成功的调用，原生失败时保留具体原因与 detail。
    fn gated_by(self, blocked: Option<&'static str>) -> Self {
        match blocked {
            Some(reason) if self.applied => Self::unavailable(reason, None),
            _ => self,
        }
    }
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Copy)]
struct WindowsEnvironment {
    build: u32,
    transparency_enabled: Option<bool>,
    high_contrast: Option<bool>,
    remote_session: bool,
}

#[cfg(target_os = "windows")]
impl WindowsEnvironment {
    fn detect() -> Self {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};

        Self {
            build: windows_version::OsVersion::current().build,
            transparency_enabled: read_transparency_enabled(),
            high_contrast: read_high_contrast(),
            // SAFETY: GetSystemMetrics 无指针参数。
            remote_session: unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 },
        }
    }

    fn block_reason(self) -> Option<&'static str> {
        availability_reason(
            self.transparency_enabled,
            self.high_contrast,
            self.remote_session,
        )
    }

    fn attach(self, mut status: WindowBackdropStatus) -> WindowBackdropStatus {
        status.windows_build = Some(self.build);
        status.transparency_enabled = self.transparency_enabled;
        status.high_contrast = self.high_contrast;
        status.remote_session = Some(self.remote_session);
        status
    }
}

fn availability_reason(
    transparency_enabled: Option<bool>,
    high_contrast: Option<bool>,
    remote_session: bool,
) -> Option<&'static str> {
    if high_contrast == Some(true) {
        Some("high_contrast")
    } else if transparency_enabled == Some(false) {
        Some("transparency_disabled")
    } else if remote_session {
        Some("remote_session")
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
fn read_transparency_enabled() -> Option<bool> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

    let subkey: Vec<u16> = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let value_name: Vec<u16> = "EnableTransparency"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut value = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: 两个字符串均以 NUL 结尾；value/size 指向有效可写内存。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut value as *mut u32).cast(),
            &mut size,
        )
    };
    (status == 0 && size == std::mem::size_of::<u32>() as u32).then_some(value != 0)
}

#[cfg(target_os = "windows")]
fn read_high_contrast() -> Option<bool> {
    use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETHIGHCONTRAST};

    let mut value = HIGHCONTRASTW {
        cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
        dwFlags: 0,
        lpszDefaultScheme: std::ptr::null_mut(),
    };
    // SAFETY: value 的 cbSize 正确，生命周期覆盖同步调用。
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            value.cbSize,
            (&mut value as *mut HIGHCONTRASTW).cast(),
            0,
        )
    };
    (ok != 0).then_some(value.dwFlags & HCF_HIGHCONTRASTON != 0)
}

#[cfg(target_os = "windows")]
fn set_checked_system_backdrop(window: &Window, kind: i32) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE};

    let hwnd = window.hwnd().map_err(|error| format!("hwnd: {error}"))?;
    // SAFETY: hwnd 来自存活的 Tauri 窗口；kind 在同步调用期间有效、大小正确。
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            DWMWA_SYSTEMBACKDROP_TYPE as u32,
            (&kind as *const i32).cast(),
            std::mem::size_of::<i32>() as u32,
        )
    };
    if result >= 0 {
        Ok(())
    } else {
        Err(format!(
            "DwmSetWindowAttribute HRESULT=0x{:08X}",
            result as u32
        ))
    }
}

#[cfg(target_os = "windows")]
fn sync_immersive_dark_mode(window: &Window, dark: bool) -> Result<(), String> {
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};

    let hwnd = window.hwnd().map_err(|error| format!("hwnd: {error}"))?;
    let value: BOOL = BOOL::from(dark);
    // SAFETY: hwnd 来自存活的 Tauri 窗口；value 在调用期间有效且大小正确。
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&value as *const BOOL).cast(),
            std::mem::size_of::<BOOL>() as u32,
        )
    };
    if result >= 0 {
        Ok(())
    } else {
        Err(format!("dark-mode HRESULT=0x{:08X}", result as u32))
    }
}

#[cfg(target_os = "windows")]
static BACKDROP_DARK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "windows")]
pub(crate) fn apply(window: &Window, dark: bool) -> WindowBackdropStatus {
    use window_vibrancy::{clear_acrylic, clear_mica};
    const WIN10_NATIVE_BACKDROP_DISABLED: bool = true;

    BACKDROP_DARK.store(dark, std::sync::atomic::Ordering::Relaxed);
    let environment = WindowsEnvironment::detect();
    if WIN10_NATIVE_BACKDROP_DISABLED {
        let _ = clear_acrylic(window);
        let _ = clear_mica(window);
        if crate::ipc::constants::windows::is_workspace_window(window.label()) {
            super::window_form::set_rounded_corners(window, false);
        }
        if let Err(error) = sync_immersive_dark_mode(window, dark) {
            tracing::warn!(target: "window_backdrop", %error, "failed to sync immersive dark mode");
        }
        return environment.attach(WindowBackdropStatus::unavailable(REASON_DISABLED, None));
    }
    let plan = plan_backdrop(
        super::window_form::backdrop_suppressed(),
        super::window_backdrop_style::vibrancy_enabled_for(window),
    );
    if !plan.applies() {
        let _ = clear_acrylic(window);
        let _ = clear_mica(window);
    }
    if plan == BackdropPlan::Suppressed {
        return environment.attach(WindowBackdropStatus::unavailable(REASON_SUPPRESSED, None));
    }

    if let Err(error) = sync_immersive_dark_mode(window, dark) {
        tracing::warn!(target: "window_backdrop", %error, "failed to sync immersive dark mode");
    }
    if plan == BackdropPlan::StyleSolid {
        return environment.attach(WindowBackdropStatus::unavailable(REASON_STYLE_SOLID, None));
    }

    // 启用背板时由 DWM 降级，系统前提只影响前端兜底，不能清掉背板导致窗口透明。
    let status = apply_native(window, dark, environment.build).gated_by(environment.block_reason());
    environment.attach(status)
}

/// 只负责调原生 API 并如实汇报结果；系统前提由调用方叠加。
#[cfg(target_os = "windows")]
fn apply_native(window: &Window, dark: bool, build: u32) -> WindowBackdropStatus {
    use window_vibrancy::{apply_acrylic, apply_mica};

    // 22523+ 直接检查 HRESULT，避免 window-vibrancy 0.6 误报成功导致 Mica 兜底失效。
    if build >= 22_523 {
        return match set_checked_system_backdrop(window, 3) {
            Ok(()) => WindowBackdropStatus::applied("acrylic"),
            Err(acrylic_error) => match set_checked_system_backdrop(window, 2) {
                Ok(()) => WindowBackdropStatus::applied("mica"),
                Err(mica_error) => WindowBackdropStatus::unavailable(
                    "apply_failed",
                    Some(format!("{acrylic_error}; {mica_error}")),
                ),
            },
        };
    }

    let tint = if dark {
        (9, 9, 11, 1)
    } else {
        (249, 250, 251, 1)
    };
    match apply_acrylic(window, Some(tint)) {
        Ok(()) => WindowBackdropStatus::applied("acrylic"),
        Err(acrylic_error) => match apply_mica(window, Some(dark)) {
            Ok(()) => WindowBackdropStatus::applied("mica"),
            Err(mica_error) => WindowBackdropStatus::unavailable(
                "unsupported",
                Some(format!("acrylic: {acrylic_error}; mica: {mica_error}")),
            ),
        },
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn apply(window: &Window, _dark: bool) -> WindowBackdropStatus {
    use window_vibrancy::{
        apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
    };

    if super::window_form::backdrop_suppressed() {
        let _ = clear_vibrancy(window);
        return WindowBackdropStatus::unavailable("suppressed", None);
    }
    match apply_vibrancy(
        window,
        NSVisualEffectMaterial::Sidebar,
        Some(NSVisualEffectState::Active),
        None,
    ) {
        Ok(()) => WindowBackdropStatus::applied("vibrancy"),
        Err(error) => WindowBackdropStatus::unavailable("apply_failed", Some(error.to_string())),
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(crate) fn apply(_window: &Window, _dark: bool) -> WindowBackdropStatus {
    WindowBackdropStatus::unavailable("unsupported", None)
}

/// 形态、档位或专版主动禁用背板时不记为故障。
fn is_expected_unavailable(status: &WindowBackdropStatus) -> bool {
    matches!(
        status.reason.as_deref(),
        Some(r) if r == REASON_SUPPRESSED || r == REASON_STYLE_SOLID || r == REASON_DISABLED
    )
}

pub(crate) fn trace(status: &WindowBackdropStatus) {
    if status.applied || is_expected_unavailable(status) {
        tracing::info!(
            target: "window_backdrop",
            applied = status.applied,
            effect = %status.effect,
            reason = ?status.reason,
            windows_build = ?status.windows_build,
            "window backdrop state"
        );
    } else {
        tracing::warn!(
            target: "window_backdrop",
            applied = false,
            reason = ?status.reason,
            detail = ?status.detail,
            windows_build = ?status.windows_build,
            transparency_enabled = ?status.transparency_enabled,
            high_contrast = ?status.high_contrast,
            remote_session = ?status.remote_session,
            "native backdrop unavailable; frontend switches to solid fallback"
        );
    }
}

pub(crate) fn reapply(window: &Window) {
    #[cfg(target_os = "windows")]
    let dark = BACKDROP_DARK.load(std::sync::atomic::Ordering::Relaxed);
    #[cfg(not(target_os = "windows"))]
    let dark = false;
    let status = apply(window, dark);
    trace(&status);
}

#[cfg(test)]
#[path = "window_backdrop_tests.rs"]
mod tests;
