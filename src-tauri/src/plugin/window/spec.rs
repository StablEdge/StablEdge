//! manifest 声明 + 授权 + 平台能力 → 实际生效的窗口规格（纯函数）。
//!
//! 未授权的敏感项（置顶 / 隐藏任务栏 / 透明 / 自定坐标）在这里降级，不报错；
//! `window.capabilities` 如实返回降级后的值。平台差异只在 [`platform_caps`] 一处决定，
//! Win10 专版合入时只改这里。

use serde::Serialize;

use crate::plugin::manifest::{
    PluginWindowChrome, PluginWindowContribution, PluginWindowLayout, PluginWindowPosition,
    PluginWindowSize, MIN_FRAMED_WINDOW_DIMENSION, MIN_FRAMELESS_WINDOW_DIMENSION,
};

/// 标题前缀与插件自定后半段之间的分隔符：`{插件名} · {后半段}`。
pub(crate) const TITLE_SEPARATOR: &str = " · ";
/// 插件可改的标题后半段上限（字符），与 bridge `window.set_title` 一致。
pub(crate) const MAX_TITLE_TAIL_CHARS: usize = 80;
/// 运行时尺寸上限（逻辑像素），与 manifest 校验一致。
const MAX_WINDOW_DIMENSION: u32 = 3840;

/// 当前平台能否做无框透明。Win10 专版合入时改为 `false`。
fn platform_supports_transparency() -> bool {
    true
}

/// 当前平台能否让系统给窗口切圆角（Win11 DWM / macOS）。
fn platform_supports_rounded_corners() -> bool {
    cfg!(any(target_os = "windows", target_os = "macos"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PlatformCaps {
    pub transparency: bool,
    pub rounded_corners: bool,
}

pub(crate) fn platform_caps() -> PlatformCaps {
    PlatformCaps {
        transparency: platform_supports_transparency(),
        rounded_corners: platform_supports_rounded_corners(),
    }
}

/// 窗口引用的 workspace 上，四项敏感窗口权限的授予情况。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct WindowGrants {
    pub always_on_top: bool,
    pub hide_taskbar: bool,
    pub transparent: bool,
    pub position: bool,
}

/// 实际生效的窗口规格。尺寸均为逻辑像素，运行时再按显示器夹紧。
#[derive(Debug, Clone)]
pub(crate) struct WindowSpec {
    pub chrome: PluginWindowChrome,
    pub plugin_name: String,
    pub title: String,
    pub resizable: bool,
    pub always_on_top: bool,
    pub taskbar: bool,
    pub transparent: bool,
    pub shadow: bool,
    pub rounded_corners: bool,
    pub size: PluginWindowSize,
    pub min_size: PluginWindowSize,
    pub max_size: Option<PluginWindowSize>,
    pub position: PluginWindowPosition,
    pub position_granted: bool,
    pub remember_bounds: bool,
    pub single_instance: bool,
    pub layouts: Vec<PluginWindowLayout>,
}

impl WindowSpec {
    /// 只有 `system` 外壳用系统原生标题栏。
    pub fn decorations(&self) -> bool {
        self.chrome == PluginWindowChrome::System
    }

    /// 透明无框窗口的唯一判断（前端对应 `isTransparentFramelessWindow`）。成立时宿主不得给
    /// 窗口挂背板、铺底色或描边：插件自绘以外的像素必须全透明（用户 11-03 硬约束）。
    pub fn is_transparent_frameless(&self) -> bool {
        self.chrome.is_frameless() && self.transparent
    }

    /// 原生窗口是否透明：`app` 外壳为了套背板也要透明（与工作区窗口一致）。
    pub fn window_transparent(&self) -> bool {
        match self.chrome {
            PluginWindowChrome::App => platform_supports_transparency(),
            PluginWindowChrome::Frameless => self.is_transparent_frameless(),
            PluginWindowChrome::System => false,
        }
    }

    /// 是否套系统背板（Mica / Acrylic / vibrancy）：只有 `app` 外壳，透明无框窗口一律不套
    /// （Acrylic 是窗口级效果，会把圆角外的透明区铺成背板底色，深色下就是黑角）。
    pub fn uses_backdrop(&self) -> bool {
        self.chrome == PluginWindowChrome::App && !self.is_transparent_frameless()
    }

    pub fn capabilities(&self) -> PluginWindowCapabilities {
        PluginWindowCapabilities {
            platform: std::env::consts::OS.to_string(),
            chrome: self.chrome,
            transparent: self.transparent,
            always_on_top: self.always_on_top,
            taskbar: self.taskbar,
            rounded_corners: self.rounded_corners,
            position: self.position_granted,
            layouts: self.layouts.clone(),
        }
    }
}

/// `window.capabilities` 的返回值：降级后的实际生效值。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowCapabilities {
    pub platform: String,
    pub chrome: PluginWindowChrome,
    pub transparent: bool,
    pub always_on_top: bool,
    pub taskbar: bool,
    pub rounded_corners: bool,
    /// 是否已获 `ui.window.position`（可调 `window.set_position` / `window.displays`）。
    pub position: bool,
    pub layouts: Vec<PluginWindowLayout>,
}

fn min_dimension(chrome: PluginWindowChrome) -> u32 {
    if chrome.is_frameless() {
        MIN_FRAMELESS_WINDOW_DIMENSION
    } else {
        MIN_FRAMED_WINDOW_DIMENSION
    }
}

fn clamp_dims(size: PluginWindowSize, floor: u32) -> PluginWindowSize {
    PluginWindowSize {
        width: size.width.clamp(floor, MAX_WINDOW_DIMENSION),
        height: size.height.clamp(floor, MAX_WINDOW_DIMENSION),
    }
}

fn fit_range(
    size: PluginWindowSize,
    min: PluginWindowSize,
    max: Option<PluginWindowSize>,
) -> PluginWindowSize {
    let upper = max.unwrap_or(PluginWindowSize {
        width: MAX_WINDOW_DIMENSION,
        height: MAX_WINDOW_DIMENSION,
    });
    PluginWindowSize {
        width: size.width.clamp(min.width, upper.width.max(min.width)),
        height: size.height.clamp(min.height, upper.height.max(min.height)),
    }
}

/// 可能被用来伪造界面的不可见 / 方向控制字符。
fn is_spoofing_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// 清洗插件给的标题后半段：去控制字符、去首尾空白、截到上限；为空返回 `None`。
pub(crate) fn sanitize_title_tail(raw: &str) -> Option<String> {
    let cleaned: String = raw.chars().filter(|c| !is_spoofing_char(*c)).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(MAX_TITLE_TAIL_CHARS).collect())
}

/// 宿主强制前缀：`{插件名} · {后半段}`，插件只能改后半段。
pub(crate) fn compose_title(plugin_name: &str, tail: &str) -> String {
    let name = plugin_name.trim();
    match sanitize_title_tail(tail) {
        Some(tail) => format!("{name}{TITLE_SEPARATOR}{tail}"),
        None => name.to_string(),
    }
}

pub(crate) fn resolve(
    declared: &PluginWindowContribution,
    plugin_name: &str,
    grants: WindowGrants,
    caps: PlatformCaps,
) -> WindowSpec {
    let chrome = declared.chrome;
    let floor = min_dimension(chrome);
    let transparent =
        chrome.is_frameless() && declared.transparent && grants.transparent && caps.transparency;
    let min_size = declared
        .min_size
        .map(|size| clamp_dims(size, floor))
        .unwrap_or(PluginWindowSize {
            width: floor,
            height: floor,
        });
    let max_size = declared.max_size.map(|size| clamp_dims(size, floor));
    let shadow = match chrome {
        PluginWindowChrome::Frameless => declared.shadow && !transparent,
        PluginWindowChrome::App | PluginWindowChrome::System => true,
    };
    WindowSpec {
        chrome,
        plugin_name: plugin_name.trim().to_string(),
        title: compose_title(plugin_name, &declared.title),
        resizable: declared.resizable,
        always_on_top: declared.always_on_top && grants.always_on_top,
        taskbar: declared.taskbar || !grants.hide_taskbar,
        transparent,
        shadow,
        rounded_corners: chrome.is_frameless() && !transparent && caps.rounded_corners,
        size: fit_range(clamp_dims(declared.size, floor), min_size, max_size),
        min_size,
        max_size,
        position: declared.position,
        position_granted: grants.position,
        remember_bounds: declared.remember_bounds,
        single_instance: declared.single_instance,
        layouts: declared.layouts.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_CAPS: PlatformCaps = PlatformCaps {
        transparency: true,
        rounded_corners: true,
    };
    const ALL_GRANTS: WindowGrants = WindowGrants {
        always_on_top: true,
        hide_taskbar: true,
        transparent: true,
        position: true,
    };

    fn float_window() -> PluginWindowContribution {
        serde_json::from_value(serde_json::json!({
            "id": "float",
            "title": "悬浮计时器",
            "workspace": "main",
            "chrome": "none",
            "taskbar": false,
            "always_on_top": true,
            "transparent": true,
            "size": { "width": 64, "height": 64 },
            "min_size": { "width": 48, "height": 48 }
        }))
        .unwrap()
    }

    #[test]
    fn ungranted_sensitive_options_are_downgraded() {
        let spec = resolve(&float_window(), "计时器", WindowGrants::default(), ALL_CAPS);
        assert!(!spec.always_on_top);
        assert!(spec.taskbar);
        assert!(!spec.transparent);
        assert!(!spec.position_granted);
        // 不透明的无框窗口交给系统切圆角。
        assert!(spec.rounded_corners);
    }

    #[test]
    fn granted_options_take_effect_and_transparent_drops_shadow() {
        let spec = resolve(&float_window(), "计时器", ALL_GRANTS, ALL_CAPS);
        assert!(spec.always_on_top && !spec.taskbar && spec.transparent);
        assert!(!spec.shadow);
        assert!(!spec.rounded_corners);
        assert!(spec.window_transparent());
        assert!(spec.is_transparent_frameless());
        assert!(!spec.uses_backdrop());
        assert!(!spec.decorations());
    }

    #[test]
    fn degraded_frameless_window_is_opaque_rounded_and_has_no_backdrop() {
        let spec = resolve(&float_window(), "计时器", WindowGrants::default(), ALL_CAPS);
        assert!(!spec.is_transparent_frameless());
        assert!(!spec.window_transparent());
        assert!(!spec.uses_backdrop());
        assert!(spec.rounded_corners);
    }

    #[test]
    fn platform_without_transparency_degrades_even_when_granted() {
        let caps = PlatformCaps {
            transparency: false,
            rounded_corners: false,
        };
        let spec = resolve(&float_window(), "计时器", ALL_GRANTS, caps);
        assert!(!spec.transparent);
        assert!(!spec.rounded_corners);
        assert!(!spec.capabilities().transparent);
    }

    #[test]
    fn sizes_are_clamped_to_chrome_floor_and_declared_range() {
        let mut window = float_window();
        window.chrome = PluginWindowChrome::System;
        window.transparent = false;
        window.min_size = None;
        window.size = PluginWindowSize {
            width: 10,
            height: 9000,
        };
        let spec = resolve(&window, "计时器", ALL_GRANTS, ALL_CAPS);
        assert_eq!(spec.min_size.width, MIN_FRAMED_WINDOW_DIMENSION);
        assert_eq!(spec.size.width, MIN_FRAMED_WINDOW_DIMENSION);
        assert_eq!(spec.size.height, MAX_WINDOW_DIMENSION);
        assert!(spec.decorations());
        assert!(!spec.window_transparent());
    }

    #[test]
    fn title_always_carries_plugin_name_prefix() {
        assert_eq!(compose_title("计时器", "专注"), "计时器 · 专注");
        assert_eq!(compose_title("计时器", "  \u{202E}  "), "计时器");
        assert_eq!(compose_title("计时器", "a\u{202E}b\nc"), "计时器 · abc");
        let long = "x".repeat(MAX_TITLE_TAIL_CHARS + 10);
        let title = compose_title("P", &long);
        assert_eq!(
            title.chars().count(),
            1 + TITLE_SEPARATOR.chars().count() + MAX_TITLE_TAIL_CHARS
        );
    }
}
