//! 主窗口系统背板应用与诊断。
//!
//! `window-vibrancy 0.6` 在 Windows 11 22523+ 调
//! `DwmSetWindowAttribute(DWMWA_SYSTEMBACKDROP_TYPE)` 时会忽略 HRESULT，失败仍返回
//! `Ok(())`，从而短路 Mica 兜底。本模块在新 Win11 上直接检查 HRESULT，并把系统透明
//! 效果、高对比度、远程会话等前提返回给前端，避免“无磨砂且无任何线索”。
//!
//! 入口统一收 [`tauri::Window`] 而不是 `WebviewWindow`：内嵌浏览器标签经
//! `Window::add_child` 挂进主窗口后，主窗口不再是单 webview，Tauri 会拒绝把它解析成
//! `WebviewWindow`（"current webview is not a WebviewWindow"），开着浏览器标签切主题
//! 时背板重套就整体失败。系统效果只认 HWND，`Window` 足够。

use super::window_backdrop_style::REASON_STYLE_SOLID;
#[cfg(target_os = "windows")]
use super::window_backdrop_style::{plan_backdrop, BackdropPlan};
use serde::Serialize;
use tauri::Window;

const EFFECT_NONE: &str = "none";
const REASON_SUPPRESSED: &str = "suppressed";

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

    /// 把系统前提叠到原生调用结果上：API 成功但系统关了透明/高对比度/远程会话，
    /// 磨砂对用户不可见，按 `applied=false` + 前提码汇报，让前端切实色；API 本身
    /// 失败时保留更具体的 `apply_failed` / `unsupported` 与 detail。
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

    BACKDROP_DARK.store(dark, std::sync::atomic::Ordering::Relaxed);
    let environment = WindowsEnvironment::detect();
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
    // 纯色档只清不套；标题栏明暗仍要跟 App 主题，所以放在暗色同步之后返回。
    if plan == BackdropPlan::StyleSolid {
        return environment.attach(WindowBackdropStatus::unavailable(REASON_STYLE_SOLID, None));
    }

    // 系统关了透明效果 / 高对比度 / 远程会话时**仍然套背板，不清**：Win11 22523+
    // 的 DWM 会自己把 Acrylic/Mica 降级成实色，这正是"关透明"的本意；此前在这里
    // clear 掉背板，只剩前端 50% 半透明层，用户关了透明反而直接看穿窗口
    // （0.4.1 "部分用户全透明"的主因）。前提不满足只体现在 `applied=false` +
    // `reason` 上，让前端切实色。
    let status = apply_native(window, dark, environment.build).gated_by(environment.block_reason());
    environment.attach(status)
}

/// 只负责调原生 API 并如实汇报结果；系统前提由调用方叠加。
#[cfg(target_os = "windows")]
fn apply_native(window: &Window, dark: bool, build: u32) -> WindowBackdropStatus {
    use window_vibrancy::{apply_acrylic, apply_mica};

    // 22523+ 的公开 DWM API 必须检查 HRESULT。`window-vibrancy 0.6` 会忽略它，
    // 造成 Acrylic 实际失败后仍返回 Ok，Mica 永远没有机会执行。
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

    // Windows 10 / Win11 早期 build 只能走 SWCA / 旧 Mica，由库负责版本分派。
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

/// 把窗口上**所有**背板层（vibrancy 与液态玻璃）藏起来。
///
/// 进岛时任何一层露出来都会在小球四周铺出一块磨砂矩形，所以是「全部」。只隐藏不摘除：
/// 0.4.5 在这里 `removeFromSuperview`，释放后 AppKit 仍引用旧视图而崩溃（保护清单 §37）。
#[cfg(target_os = "macos")]
pub(crate) fn clear_all(window: &Window) {
    super::window_glass::hide_all(window);
}

/// macOS：`dark` 不再忽略——记下来供 [`reapply`] 用，并按 App 主题设窗口外观（M1，
/// 见 `window_appearance` 模块头）；「窗口背景 = 纯色」时只清不套（M2）。
#[cfg(target_os = "macos")]
pub(crate) fn apply(window: &Window, dark: bool) -> WindowBackdropStatus {
    use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};

    super::window_appearance::remember_dark(dark);
    super::window_appearance::sync_window(window);
    // 背板层只显隐不摘除（保护清单 §37）：每种层至多建一次，明暗由窗口外观驱动、
    // 背板视图自己跟着变。0.4.5 每次都「摘掉再插」，切「液态玻璃」、闲置时系统自动换外观后
    // 崩在 AppKit 约束更新 / 鼠标事件里（引用已释放的旧视图）。
    if super::window_form::backdrop_suppressed() {
        clear_all(window);
        return WindowBackdropStatus::unavailable("suppressed", None);
    }
    if !super::window_appearance::vibrancy_enabled_for(window) {
        clear_all(window);
        return WindowBackdropStatus::unavailable(REASON_STYLE_SOLID, None);
    }
    // 液态玻璃档：系统支持就显示 NSGlassEffectView；不支持 / 失败退回下面的 vibrancy。
    if super::window_appearance::glass_enabled_for(window) {
        match super::window_glass::show_glass(window, dark) {
            Ok(()) => return WindowBackdropStatus::applied("glass"),
            Err(error) => {
                tracing::info!(target: "window_backdrop", %error, "liquid glass unavailable, falling back to vibrancy");
            }
        }
    }
    let created = super::window_glass::show_vibrancy(window, || {
        apply_vibrancy(
            window,
            NSVisualEffectMaterial::Sidebar,
            Some(NSVisualEffectState::Active),
            None,
        )
        .map_err(|error| error.to_string())
    });
    match created {
        Ok(()) => WindowBackdropStatus::applied("vibrancy"),
        Err(error) => WindowBackdropStatus::unavailable("apply_failed", Some(error)),
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(crate) fn apply(_window: &Window, _dark: bool) -> WindowBackdropStatus {
    WindowBackdropStatus::unavailable("unsupported", None)
}

/// 宿主主动不套背板（进岛、「窗口背景 = 纯色」）是正常态，不是故障。
fn is_expected_unavailable(status: &WindowBackdropStatus) -> bool {
    matches!(status.reason.as_deref(), Some(r) if r == REASON_SUPPRESSED || r == REASON_STYLE_SOLID)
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
    // macOS：与 Windows 的 `BACKDROP_DARK` 一样记住最近一次 App 明暗（M1）。
    #[cfg(target_os = "macos")]
    let dark = super::window_appearance::last_dark();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let dark = false;
    let status = apply(window, dark);
    trace(&status);
}

#[cfg(test)]
#[path = "window_backdrop_tests.rs"]
mod tests;
