//! macOS：窗口外观（`NSWindow.appearance`）与 App 浅色 / 深色解耦，以及「窗口背景」档位。
//!
//! **只有 macOS 需要这一层。** 上游 domode 只在 Windows 上开发：Windows 的明暗由
//! `window_backdrop` 里的 `DWMWA_USE_IMMERSIVE_DARK_MODE` 按 App 主题同步；macOS 侧原生
//! 标题栏、红绿灯、`NSVisualEffectView` 材质与 WKWebView 的系统色 / `prefers-color-scheme`
//! 都按 **NSWindow 的 effectiveAppearance** 渲染。窗口外观从未设置时它们一律跟随系统，
//! 于是「系统浅色 + App 深色」时顶栏取了浅色模式的颜色（M1）。
//!
//! 这里按 App 主题给窗口设外观：浅色 `NSAppearanceNameAqua`、深色
//! `NSAppearanceNameDarkAqua`、「跟随系统」设 `nil`。
//!
//! 为什么**不用** `tauri::Window::set_theme`：tao 的 macOS 实现改的是
//! `NSApp.appearance`（应用级），之后 `NSApp.effectiveAppearance` / `window.theme()` /
//! `ThemeChanged` 全都变成 App 主题，「跟随系统」就再也读不到系统真实值（死循环）。
//! 这里只改单个 `NSWindow`，应用级外观保持 `nil`，[`system_theme_wire`] 读
//! `NSApp.effectiveAppearance` 仍然是系统真实主题。
//!
//! 「窗口背景」三档（M2）：`clear`（透明，老 mac 版 0.5 / 0.55）、`soft`（弱透明，
//! domode 的 0.88）、`solid`（纯色，宿主摘掉 vibrancy）。前端按档位改 CSS 变量；宿主
//! 只关心 `solid` 时不套 `NSVisualEffectView`，见 `window_backdrop::apply`（macOS 版）。
//!
//! 状态与 Windows 的 `BACKDROP_DARK` 一样是进程级：App 主题与背景档位对所有工作区
//! 窗口相同；各窗口的前端 `ThemeBridge` 各自把同一份设置同步过来。

use crate::commands::error::{CommandResult, SerializableError};
use tauri::Window;

/// `NSAppearanceNameAqua` 的字符串值（AppKit 常量本身就是这个字符串）。
const APPEARANCE_AQUA: &str = "NSAppearanceNameAqua";
/// `NSAppearanceNameDarkAqua` 的字符串值。
const APPEARANCE_DARK_AQUA: &str = "NSAppearanceNameDarkAqua";

/// App 主题设置（与前端 `ThemeMode` 同一 wire 值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AppThemeMode {
    System,
    Light,
    Dark,
}

/// 「窗口背景」档位（与前端 `BackdropStyle` 同一 wire 值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackdropStyle {
    /// 透明：老 mac 版的 0.5 / 0.55 半透明层 + vibrancy。默认值。
    Clear,
    /// 弱透明：domode 的 0.88 半透明层 + vibrancy。
    Soft,
    /// 纯色：实色背景，宿主摘掉 vibrancy。
    Solid,
    /// 液态玻璃：macOS 26+ 用 `NSGlassEffectView`（见 `window_glass`），旧系统退回 vibrancy。
    Glass,
}

pub(crate) fn parse_theme_mode(value: &str) -> Option<AppThemeMode> {
    match value {
        "system" => Some(AppThemeMode::System),
        "light" => Some(AppThemeMode::Light),
        "dark" => Some(AppThemeMode::Dark),
        _ => None,
    }
}

pub(crate) fn parse_backdrop_style(value: &str) -> Option<BackdropStyle> {
    match value {
        "clear" => Some(BackdropStyle::Clear),
        "soft" => Some(BackdropStyle::Soft),
        "solid" => Some(BackdropStyle::Solid),
        "glass" => Some(BackdropStyle::Glass),
        _ => None,
    }
}

/// 窗口应设的外观名；`None` 表示设 `nil`（跟随系统）。
///
/// `mode` 为 `None`（前端还没下发主题设置，例如启动首帧 `setup_app` 套背板时）按
/// `dark` 设显式外观——`window_set_backdrop(dark)` 单独调用也能把窗口外观压到 App 主题。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn resolve_appearance(mode: Option<AppThemeMode>, dark: bool) -> Option<&'static str> {
    match mode {
        Some(AppThemeMode::System) => None,
        Some(AppThemeMode::Light) => Some(APPEARANCE_AQUA),
        Some(AppThemeMode::Dark) => Some(APPEARANCE_DARK_AQUA),
        None if dark => Some(APPEARANCE_DARK_AQUA),
        None => Some(APPEARANCE_AQUA),
    }
}

/// `bestMatchFromAppearancesWithNames` 的结果 → 前端 wire 值（`"light"` / `"dark"`）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn appearance_wire(name: &str) -> &'static str {
    if name == APPEARANCE_DARK_AQUA {
        "dark"
    } else {
        "light"
    }
}

/// 是否给窗口套 vibrancy。纯色档摘掉；但岛（主窗口缩成的小球 / 胶囊）不受「窗口背景」
/// 设置影响，胶囊始终保留磨砂（前端 CSS 同样在 `data-app-form="island"` 下不覆盖）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn vibrancy_wanted(style: BackdropStyle, island: bool) -> bool {
    island || style != BackdropStyle::Solid
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn encode_mode(mode: Option<AppThemeMode>) -> u8 {
    match mode {
        None => 0,
        Some(AppThemeMode::System) => 1,
        Some(AppThemeMode::Light) => 2,
        Some(AppThemeMode::Dark) => 3,
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn decode_mode(raw: u8) -> Option<AppThemeMode> {
    match raw {
        1 => Some(AppThemeMode::System),
        2 => Some(AppThemeMode::Light),
        3 => Some(AppThemeMode::Dark),
        _ => None,
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn encode_style(style: BackdropStyle) -> u8 {
    match style {
        BackdropStyle::Clear => 0,
        BackdropStyle::Soft => 1,
        BackdropStyle::Solid => 2,
        BackdropStyle::Glass => 3,
    }
}

/// 未知值回落「透明」：与前端默认档一致。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn decode_style(raw: u8) -> BackdropStyle {
    match raw {
        1 => BackdropStyle::Soft,
        2 => BackdropStyle::Solid,
        3 => BackdropStyle::Glass,
        _ => BackdropStyle::Clear,
    }
}

#[cfg(target_os = "macos")]
mod state {
    use super::{
        decode_mode, decode_style, encode_mode, encode_style, AppThemeMode, BackdropStyle,
    };
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

    static MODE: AtomicU8 = AtomicU8::new(0);
    static STYLE: AtomicU8 = AtomicU8::new(0);
    static DARK: AtomicBool = AtomicBool::new(false);

    pub(crate) fn set_settings(mode: AppThemeMode, style: BackdropStyle) {
        MODE.store(encode_mode(Some(mode)), Ordering::Relaxed);
        STYLE.store(encode_style(style), Ordering::Relaxed);
    }

    pub(crate) fn mode() -> Option<AppThemeMode> {
        decode_mode(MODE.load(Ordering::Relaxed))
    }

    pub(crate) fn style() -> BackdropStyle {
        decode_style(STYLE.load(Ordering::Relaxed))
    }

    pub(crate) fn remember_dark(dark: bool) {
        DARK.store(dark, Ordering::Relaxed);
    }

    pub(crate) fn last_dark() -> bool {
        DARK.load(Ordering::Relaxed)
    }
}

#[cfg(target_os = "macos")]
pub(crate) use state::{last_dark, remember_dark};

/// 当前窗口是否应套 vibrancy（见 [`vibrancy_wanted`]）。
#[cfg(target_os = "macos")]
pub(crate) fn vibrancy_enabled_for(window: &Window) -> bool {
    use super::window_form::{current, AppForm};
    let island =
        window.label() == crate::ipc::constants::windows::MAIN && current() == AppForm::Island;
    vibrancy_wanted(state::style(), island)
}

/// 是否用液态玻璃代替 vibrancy：选了「液态玻璃」且不是岛（胶囊仍走原磨砂）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn glass_wanted(style: BackdropStyle, island: bool) -> bool {
    !island && style == BackdropStyle::Glass
}

/// 当前窗口是否应套液态玻璃（见 [`glass_wanted`]）。
#[cfg(target_os = "macos")]
pub(crate) fn glass_enabled_for(window: &Window) -> bool {
    use super::window_form::{current, AppForm};
    let island =
        window.label() == crate::ipc::constants::windows::MAIN && current() == AppForm::Island;
    glass_wanted(state::style(), island)
}

/// 按已记住的 App 主题设置把窗口外观同步过去。AppKit 只能在主线程碰：同步命令与窗口
/// 事件本来就在主线程，直接设；异步命令（如新建工作区窗口）转交主线程。
#[cfg(target_os = "macos")]
pub(crate) fn sync_window(window: &Window) {
    let name = resolve_appearance(state::mode(), state::last_dark());
    if objc2::MainThreadMarker::new().is_some() {
        set_window_appearance(window, name);
        return;
    }
    let target = window.clone();
    if let Err(error) = window.run_on_main_thread(move || set_window_appearance(&target, name)) {
        tracing::warn!(target: "window_appearance", %error, "dispatch window appearance failed");
    }
}

#[cfg(target_os = "macos")]
fn set_window_appearance(window: &Window, name: Option<&'static str>) {
    use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSWindow};
    use objc2_foundation::NSString;

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    // SAFETY: `ns_window` 交出的是该 tauri 窗口存活的 NSWindow；调用方保证在主线程。
    let ns: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
    let appearance = match name {
        Some(name) => {
            let Some(appearance) = NSAppearance::appearanceNamed(&NSString::from_str(name)) else {
                tracing::warn!(target: "window_appearance", name, "NSAppearance::appearanceNamed returned nil");
                return;
            };
            Some(appearance)
        }
        None => None,
    };
    ns.setAppearance(appearance.as_deref());
}

/// 系统真实主题（`"light"` / `"dark"`）：读**应用级** `NSApp.effectiveAppearance`。
///
/// 窗口外观被设成 App 主题后，`NSWindow.effectiveAppearance` 与 WKWebView 的
/// `prefers-color-scheme` 都只反映 App 主题，不能再拿来判断系统；本模块从不改
/// `NSApp.appearance`，所以应用级 effectiveAppearance 始终跟随系统。不在主线程时返回
/// `None`，调用方回落 `window.theme()`（tao 同样读 NSApp，只是可能滞后一拍）。
#[cfg(target_os = "macos")]
pub(crate) fn system_theme_wire() -> Option<&'static str> {
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSArray, NSString};

    let mtm = objc2::MainThreadMarker::new()?;
    let app = NSApplication::sharedApplication(mtm);
    let names = NSArray::from_retained_slice(&[
        NSString::from_str(APPEARANCE_AQUA),
        NSString::from_str(APPEARANCE_DARK_AQUA),
    ]);
    let best = app
        .effectiveAppearance()
        .bestMatchFromAppearancesWithNames(&names)?;
    Some(appearance_wire(&best.to_string()))
}

/// macOS 专用：下发 App 主题设置与「窗口背景」档位，并立刻把窗口外观同步过去。
///
/// 前端 `ThemeBridge` 随后会调 `window_set_backdrop(dark)` 按档位重套 vibrancy；本命令
/// 只记设置、设外观。非 macOS 只校验参数、不做任何事（Windows 行为不变）。前端经
/// `invokeCommand<void>` 调用（me-mac 上绑定名单与 handler 同一条链，带 specta）。
#[tauri::command]
#[specta::specta]
pub fn window_macos_set_appearance(
    window: Window,
    mode: String,
    backdrop_style: String,
) -> CommandResult<()> {
    let parsed_mode = parse_theme_mode(&mode)
        .ok_or_else(|| SerializableError::validation(format!("unknown theme mode: {mode}")))?;
    let parsed_style = parse_backdrop_style(&backdrop_style).ok_or_else(|| {
        SerializableError::validation(format!("unknown backdrop style: {backdrop_style}"))
    })?;
    #[cfg(target_os = "macos")]
    {
        state::set_settings(parsed_mode, parsed_style);
        sync_window(&window);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&window, parsed_mode, parsed_style);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_mode_and_backdrop_style_parse_only_known_wire_values() {
        assert_eq!(parse_theme_mode("system"), Some(AppThemeMode::System));
        assert_eq!(parse_theme_mode("light"), Some(AppThemeMode::Light));
        assert_eq!(parse_theme_mode("dark"), Some(AppThemeMode::Dark));
        assert_eq!(parse_theme_mode("Dark"), None);
        assert_eq!(parse_backdrop_style("clear"), Some(BackdropStyle::Clear));
        assert_eq!(parse_backdrop_style("soft"), Some(BackdropStyle::Soft));
        assert_eq!(parse_backdrop_style("solid"), Some(BackdropStyle::Solid));
        assert_eq!(parse_backdrop_style("glass"), Some(BackdropStyle::Glass));
        assert_eq!(parse_backdrop_style("opaque"), None);
    }

    /// 「跟随系统」必须设 nil，否则窗口外观被钉死、系统切换不再即时生效。
    #[test]
    fn appearance_follows_app_mode_and_system_mode_is_nil() {
        assert_eq!(resolve_appearance(Some(AppThemeMode::System), true), None);
        assert_eq!(resolve_appearance(Some(AppThemeMode::System), false), None);
        assert_eq!(
            resolve_appearance(Some(AppThemeMode::Light), true),
            Some("NSAppearanceNameAqua")
        );
        assert_eq!(
            resolve_appearance(Some(AppThemeMode::Dark), false),
            Some("NSAppearanceNameDarkAqua")
        );
    }

    #[test]
    fn appearance_without_mode_falls_back_to_dark_flag() {
        assert_eq!(
            resolve_appearance(None, true),
            Some("NSAppearanceNameDarkAqua")
        );
        assert_eq!(
            resolve_appearance(None, false),
            Some("NSAppearanceNameAqua")
        );
    }

    #[test]
    fn appearance_names_map_to_wire_values() {
        assert_eq!(appearance_wire("NSAppearanceNameDarkAqua"), "dark");
        assert_eq!(appearance_wire("NSAppearanceNameAqua"), "light");
        assert_eq!(appearance_wire("NSAppearanceNameVibrantDark"), "light");
    }

    #[test]
    fn solid_style_drops_vibrancy_except_on_island() {
        assert!(vibrancy_wanted(BackdropStyle::Clear, false));
        assert!(vibrancy_wanted(BackdropStyle::Soft, false));
        assert!(!vibrancy_wanted(BackdropStyle::Solid, false));
        assert!(vibrancy_wanted(BackdropStyle::Solid, true));
    }

    #[test]
    fn stored_settings_round_trip_and_default_to_clear() {
        for mode in [
            None,
            Some(AppThemeMode::System),
            Some(AppThemeMode::Light),
            Some(AppThemeMode::Dark),
        ] {
            assert_eq!(decode_mode(encode_mode(mode)), mode);
        }
        for style in [
            BackdropStyle::Clear,
            BackdropStyle::Soft,
            BackdropStyle::Solid,
        ] {
            assert_eq!(decode_style(encode_style(style)), style);
        }
        assert_eq!(decode_style(0), BackdropStyle::Clear);
        assert_eq!(decode_style(200), BackdropStyle::Clear);
        assert_eq!(decode_mode(200), None);
    }
}
