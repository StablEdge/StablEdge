//! 把应用的明暗主题偏好同步给内嵌浏览器子 WebView。
//!
//! 子 WebView 加载外部站点，不继承主窗口 DOM class，默认按 WebView/系统主题渲染，
//! 导致「应用切到深色但网页仍是白天模式」。本模块优先走 WebView2 原生
//! `Profile.PreferredColorScheme`，这会影响站点的原生 `prefers-color-scheme` 判断；
//! 注入脚本只作为 JS `matchMedia("(prefers-color-scheme: ...)")` 的轻量兜底，不直接
//! 改写网站 DOM 样式或 `<meta name="color-scheme">`。
//!
//! 边界（best-effort，见 review log）：Windows/WebView2 可原生影响 CSS/JS 的系统
//! 主题偏好；macOS 尝试设置 WKWebView 对应 NSView appearance；其它平台、老 WebView2
//! 版本或原生调用失败时回退到 JS shim，纯 CSS 媒体查询可能不受影响。
//!
//! 原生底色（WebView2 `DefaultBackgroundColor`）不跟主题：网页的 html/body 没给背景时
//! Chromium 露出的正是这层底色，深色底会透进本来白底的站点（11-22 Pinterest 部分区域变黑）。
//! 所以网页一律用浏览器默认白；只有宿主自己画的 `about:blank` 用主题色，避免新建空白页白闪。

#[cfg(windows)]
#[cfg(feature = "gui")]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
    COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
};
#[cfg(windows)]
use windows_core::Interface;

/// 深色主题在 `color-scheme` / `matchMedia` shim 中的取值。
const THEME_DARK: &str = "dark";

/// 浅色主题在 `color-scheme` / `matchMedia` shim 中的取值。
const THEME_LIGHT: &str = "light";

const WEBVIEW_BACKGROUND_DARK: tauri::webview::Color = tauri::webview::Color(23, 23, 23, 255);
const WEBVIEW_BACKGROUND_LIGHT: tauri::webview::Color = tauri::webview::Color(245, 245, 245, 255);

/// 网页的原生底色：与浏览器对未声明背景页面的默认画布一致，深浅主题都不反转。
pub const WEBVIEW_PAGE_BACKGROUND: tauri::webview::Color =
    tauri::webview::Color(255, 255, 255, 255);

/// 宿主完全控制、可以按主题上色的空白页。
const HOST_BLANK_SCHEME: &str = "about";
const HOST_BLANK_PATH: &str = "blank";

/// `about:blank` 由宿主画背景（见 [`blank_page_theme_script`]），其余都是网站自己的页面。
pub fn is_host_blank_page(url: &url::Url) -> bool {
    url.scheme() == HOST_BLANK_SCHEME && url.path() == HOST_BLANK_PATH
}

/// 标签当前（或即将）显示 `url` 时应设的原生底色：空白页跟主题，网页一律默认白。
pub fn tab_background_color(dark: bool, url: &url::Url) -> tauri::webview::Color {
    if is_host_blank_page(url) {
        webview_background_color(dark)
    } else {
        WEBVIEW_PAGE_BACKGROUND
    }
}

/// 新文档提交时要切到的原生底色；`None` 表示保持不变。
///
/// 调用时机是 wry 的 `PageLoadEvent::Started`，在 WebView2 上即 `ContentLoading`：新文档
/// 已提交、尚未首绘，此时切白不会闪。空白页保持原值：它自己画背景，原值就是主题色或网页白。
pub fn committed_page_background(url: &url::Url) -> Option<tauri::webview::Color> {
    (!is_host_blank_page(url)).then_some(WEBVIEW_PAGE_BACKGROUND)
}

/// 宿主空白页的主题底色；与编辑器 pane 基色一致。网页不要用它，见 [`tab_background_color`]。
pub fn webview_background_color(dark: bool) -> tauri::webview::Color {
    if dark {
        WEBVIEW_BACKGROUND_DARK
    } else {
        WEBVIEW_BACKGROUND_LIGHT
    }
}

/// 在支持的平台上设置 WebView 原生 `prefers-color-scheme` 主题偏好。
///
/// Windows WebView2 通过 `Profile.PreferredColorScheme` 影响站点原生系统主题判断；
/// macOS 对 WKWebView/NSView 设置 appearance。失败只记录 warning，调用方仍可继续
/// 执行 JS shim 兜底。
pub fn apply_native_theme(webview: &tauri::Webview, dark: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let theme = if dark {
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
        } else {
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
        };
        webview
            .with_webview(move |platform| {
                let result = unsafe {
                    platform
                        .controller()
                        .CoreWebView2()
                        .and_then(|wv| wv.cast::<ICoreWebView2_13>())
                        .and_then(|wv| wv.Profile())
                        .and_then(|profile| profile.SetPreferredColorScheme(theme))
                };
                if let Err(e) = result {
                    tracing::warn!(
                        target: "stabledge::browser_theme",
                        error = %e,
                        "set webview preferred color scheme failed"
                    );
                }
            })
            .map_err(|e| e.to_string())
    }

    #[cfg(target_os = "macos")]
    {
        webview
            .with_webview(move |platform| {
                let result = unsafe { apply_macos_appearance(&platform, dark) };
                if let Err(e) = result {
                    tracing::warn!(
                        target: "stabledge::browser_theme",
                        error = %e,
                        "set WKWebView appearance failed"
                    );
                }
            })
            .map_err(|e| e.to_string())
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (webview, dark);
        Ok(())
    }
}

#[cfg(target_os = "macos")]
unsafe fn apply_macos_appearance(
    platform: &tauri::webview::PlatformWebview,
    dark: bool,
) -> Result<(), String> {
    use objc2_app_kit::{
        NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
        NSView,
    };

    let raw = platform.inner().cast::<NSView>();
    let view = raw
        .as_ref()
        .ok_or_else(|| "WKWebView/NSView pointer is null".to_string())?;
    let name = if dark {
        NSAppearanceNameDarkAqua
    } else {
        NSAppearanceNameAqua
    };
    let appearance = NSAppearance::appearanceNamed(name)
        .ok_or_else(|| "NSAppearance::appearanceNamed returned nil".to_string())?;
    view.setAppearance(Some(&appearance));
    Ok(())
}

/// 生成把 `dark` 主题偏好同步到当前页面的 JS 兜底脚本。
///
/// 既可作为 WebView 创建时的 `initialization_script`（每次导航在页面脚本前运行，
/// 保证依赖 JS 的站点 `matchMedia` 即拿到正确值），也可在运行期主题切换时对 hot
/// WebView `eval` 重放。脚本不写 `documentElement.style` / `meta[color-scheme]`，
/// 避免直接改变网站渲染，只伪造系统偏好查询结果。
pub fn theme_sync_script(dark: bool) -> String {
    let theme = if dark { THEME_DARK } else { THEME_LIGHT };
    // 注意：返回的是浏览器侧 JS；这里只注入受控的 "dark" / "light" 字面量，
    // 不拼接任何外部输入，无注入面。
    format!(
        r#"(() => {{
  try {{
    window.__stabledgePreferredColorScheme = "{theme}";
    if (!window.__stabledgeThemeShim && typeof window.matchMedia === "function") {{
      window.__stabledgeThemeShim = true;
      const native = window.matchMedia.bind(window);
      window.matchMedia = (query) => {{
        const mql = native(query);
        if (typeof query === "string" && query.indexOf("prefers-color-scheme") !== -1) {{
          const wantsDark = query.indexOf("dark") !== -1;
          try {{
            Object.defineProperty(mql, "matches", {{
              configurable: true,
              get: () => {{
                const isDark = window.__stabledgePreferredColorScheme === "dark";
                return wantsDark ? isDark : !isDark;
              }},
            }});
          }} catch (_) {{}}
        }}
        return mql;
      }};
    }}
  }} catch (_) {{}}
}})();"#
    )
}

/// 空白新标签页由宿主完全控制，可安全设置画布底色，消除 WebView2 默认白色首帧。
///
/// 严格限定 `about:blank`，不改写任何外部网站的 DOM 或配色。
pub fn blank_page_theme_script(dark: bool) -> String {
    let theme = if dark { THEME_DARK } else { THEME_LIGHT };
    let background = webview_background_color(dark);
    let color = format!(
        "#{:02x}{:02x}{:02x}",
        background.0, background.1, background.2
    );
    format!(
        r#"(() => {{
  const apply = () => {{
    if (window.location.href !== "about:blank") return;
    const root = document.documentElement;
    if (root) {{
      root.style.backgroundColor = "{color}";
      root.style.colorScheme = "{theme}";
    }}
    if (document.body) {{
      document.body.style.margin = "0";
      document.body.style.backgroundColor = "{color}";
    }}
  }};
  apply();
  document.addEventListener("DOMContentLoaded", apply, {{ once: true }});
}})();"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_requested_theme_token() {
        assert!(
            theme_sync_script(true).contains("window.__stabledgePreferredColorScheme = \"dark\"")
        );
        assert!(
            theme_sync_script(false).contains("window.__stabledgePreferredColorScheme = \"light\"")
        );
    }

    #[test]
    fn installs_matchmedia_shim_once_guard() {
        let s = theme_sync_script(true);
        assert!(s.contains("__stabledgeThemeShim"));
        assert!(s.contains("prefers-color-scheme"));
    }

    #[test]
    fn does_not_force_page_color_scheme_styles() {
        let s = theme_sync_script(true);
        assert!(!s.contains("documentElement.style.colorScheme"));
        assert!(!s.contains("meta"));
    }

    fn url(raw: &str) -> url::Url {
        url::Url::parse(raw).expect("valid url")
    }

    #[test]
    fn web_pages_get_the_browser_default_white_in_both_themes() {
        for raw in [
            "https://www.pinterest.com/",
            "http://localhost:1430/x",
            "file:///C:/a.html",
        ] {
            assert_eq!(
                tab_background_color(true, &url(raw)),
                WEBVIEW_PAGE_BACKGROUND
            );
            assert_eq!(
                tab_background_color(false, &url(raw)),
                WEBVIEW_PAGE_BACKGROUND
            );
        }
        assert_eq!(
            WEBVIEW_PAGE_BACKGROUND,
            tauri::webview::Color(255, 255, 255, 255)
        );
    }

    #[test]
    fn only_the_host_blank_page_follows_the_theme() {
        let blank = url("about:blank");
        assert!(is_host_blank_page(&blank));
        assert!(!is_host_blank_page(&url("about:srcdoc")));
        assert_eq!(tab_background_color(true, &blank), WEBVIEW_BACKGROUND_DARK);
        assert_eq!(
            tab_background_color(false, &blank),
            WEBVIEW_BACKGROUND_LIGHT
        );
    }

    #[test]
    fn committing_a_web_page_switches_to_white_and_blank_keeps_its_color() {
        assert_eq!(
            committed_page_background(&url("https://www.pinterest.com/")),
            Some(WEBVIEW_PAGE_BACKGROUND)
        );
        assert_eq!(committed_page_background(&url("about:blank")), None);
    }

    /// 宿主主题底色只能经 `tab_background_color` 按 URL 选择，不能再无条件设给网页。
    #[test]
    fn browser_tab_never_sets_the_theme_background_unconditionally() {
        let create = include_str!("browser_tab/create.rs");
        let helpers = include_str!("browser_tab/helpers.rs");
        let background = include_str!("browser_tab/page_background.rs");
        for (name, source) in [
            ("create.rs", create),
            ("helpers.rs", helpers),
            ("page_background.rs", background),
        ] {
            assert!(
                !source.contains("webview_background_color("),
                "{name} 不能直接取主题底色，改用 tab_background_color"
            );
        }
        assert!(create.contains("tab_background_color(dark, &parsed)"));
        assert!(create.contains("apply_committed_page_background(OP, &webview, payload.url())"));
        assert!(helpers.contains("apply_tab_background(op, label, webview, dark)"));
        assert!(background.contains("tab_background_color(dark, &url)"));
        assert!(background.contains("committed_page_background(url)"));
    }

    #[test]
    fn blank_page_style_is_scoped_and_matches_theme() {
        let dark = blank_page_theme_script(true);
        assert!(dark.contains(r#"window.location.href !== "about:blank""#));
        assert!(dark.contains(r##""#171717""##));
        assert!(blank_page_theme_script(false).contains(r##""#f5f5f5""##));
    }
}
