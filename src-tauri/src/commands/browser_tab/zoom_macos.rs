//! macOS：编辑区浏览器标签的 fit-to-width 与用户缩放改用 WKWebView 原生 `pageZoom`（§76）。
//!
//! 共用实现（`helpers::browser_fit_zoom_script`）给 `<body>` 写 `transform: scale()`。
//! 带 transform 的 body 会成为 `position: fixed` 后代的包含块：站点的登录弹窗、全屏遮罩
//! 不再相对视口定位，而是相对整页高的 body，表现为飞书「登录/注册」只剩半透明遮罩、
//! 对话框被盖住或落到可视区外，全屏固定布局的登录页（微博 passport）高度塌成 0 而白屏。
//!
//! `pageZoom` 等同 Safari 的 ⌘+/⌘-：改的是布局视口（`innerWidth` = 视图宽 / zoom），
//! 固定定位、媒体查询、`getBoundingClientRect` 与 `elementFromPoint` 口径一致，
//! Agent 操作用户标签（§75）算出的坐标也不用换算。缩放倍率 = fit 系数 × 用户缩放，
//! 两者按标签 label 记在宿主。页面里的 ⌘+/⌘-、⌃滚轮（`user_zoom` 脚本）改动用户缩放后，
//! 通过 `stabledge-zoom://user?z=` 伪导航通知宿主，由 `on_navigation` 截下（与右键下载同法）。
//! 站点 CSP / 脚本拦截导致收不到信令时只是页内缩放不生效，不影响 fit。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// 页内用户缩放变更的伪导航 scheme（只在 `on_navigation` 里截获，永不放行）。
pub(super) const ZOOM_SIGNAL_SCHEME: &str = "stabledge-zoom";

/// 与 `browser_fit_zoom_script` 的 `MIN_ZOOM` 一致：fit × 用户的最终下限。
const MIN_ZOOM: f64 = 0.2;

#[derive(Clone, Copy, Debug, PartialEq)]
struct TabZoom {
    fit: f64,
    user: f64,
}

impl Default for TabZoom {
    fn default() -> Self {
        Self {
            fit: 1.0,
            user: 1.0,
        }
    }
}

impl TabZoom {
    fn native(self) -> f64 {
        (self.fit * self.user).max(MIN_ZOOM)
    }
}

static ZOOMS: LazyLock<Mutex<HashMap<String, TabZoom>>> = LazyLock::new(Default::default);

fn update(label: &str, f: impl FnOnce(&mut TabZoom)) -> TabZoom {
    let mut map = ZOOMS.lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(label.to_string()).or_default();
    f(entry);
    *entry
}

fn sanitize(value: f64, lo: f64, hi: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value.clamp(lo, hi)
    } else {
        1.0
    }
}

/// 前端下发新的 fit 系数：返回 `(原生 pageZoom, 当前用户缩放)`。
pub(super) fn set_fit(label: &str, fit: f64) -> (f64, f64) {
    let z = update(label, |z| z.fit = sanitize(fit, MIN_ZOOM, 1.0));
    (z.native(), z.user)
}

/// 页内用户缩放变更：返回新的原生 pageZoom。
pub(super) fn set_user(label: &str, user: f64) -> f64 {
    use super::user_zoom::{BROWSER_USER_ZOOM_MAX, BROWSER_USER_ZOOM_MIN};
    update(label, |z| {
        z.user = sanitize(user, BROWSER_USER_ZOOM_MIN, BROWSER_USER_ZOOM_MAX)
    })
    .native()
}

/// 标签 WebView 关闭时丢掉它的缩放记录（label 含账号代次与标签 id，不会复用到别的标签）。
pub(super) fn forget(label: &str) {
    ZOOMS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

/// 解析页内用户缩放信令 `stabledge-zoom://user?z=<倍率>`；不是信令返回 `None`，
/// 是信令但参数坏了返回 `Some(None)`（调用方照样拦下，不放行这次导航）。
pub(super) fn parse_signal(target: &url::Url) -> Option<Option<f64>> {
    if target.scheme() != ZOOM_SIGNAL_SCHEME {
        return None;
    }
    Some(
        target
            .query_pairs()
            .find(|(k, _)| k == "z")
            .and_then(|(_, v)| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0),
    )
}

/// 每次 fit 下发时注入页面：同步页内用户缩放值，并把 `__stabledgeFit` 换成发信令。
/// 不写任何页面样式（原生 pageZoom 已完成缩放）。
pub(super) fn page_sync_script(fit: f64, user: f64) -> String {
    format!(
        r#"
(() => {{
  window.__stabledgeFitRequested = {fit};
  window.__stabledgeUserZoom = {user};
  try {{
    if ({user} === 1) window.sessionStorage.removeItem("__stabledge_user_zoom");
    else window.sessionStorage.setItem("__stabledge_user_zoom", String({user}));
  }} catch (_) {{}}
  window.__stabledgeFit = () => {{
    const z = window.__stabledgeUserZoom || 1;
    try {{ window.location.href = "{ZOOM_SIGNAL_SCHEME}://user?z=" + z; }} catch (_) {{}}
  }};
}})();
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_zoom_multiplies_fit_and_user_with_floor() {
        let label = "test-zoom-macos-a";
        assert_eq!(set_fit(label, 0.7), (0.7, 1.0));
        assert!((set_user(label, 1.5) - 1.05).abs() < 1e-9);
        assert!((set_fit(label, 0.5).0 - 0.75).abs() < 1e-9);
        // 用户缩放夹在 user_zoom 上下限内，最终倍率不低于 MIN_ZOOM。
        assert!((set_user(label, 0.01) - 0.2).abs() < 1e-9);
        // 坏值回落 1.0。
        assert_eq!(set_fit(label, f64::NAN).0, (1.0 * 0.3_f64).max(MIN_ZOOM));
        // 关闭后重新开始：fit 与用户缩放都回到 1。
        forget(label);
        assert_eq!(set_fit(label, 0.8), (0.8, 1.0));
        forget(label);
    }

    #[test]
    fn signal_parsing() {
        let ok = url::Url::parse("stabledge-zoom://user?z=1.2").unwrap();
        assert_eq!(parse_signal(&ok), Some(Some(1.2)));
        let bad = url::Url::parse("stabledge-zoom://user?z=abc").unwrap();
        assert_eq!(parse_signal(&bad), Some(None));
        let other = url::Url::parse("https://example.com/?z=1").unwrap();
        assert_eq!(parse_signal(&other), None);
    }

    #[test]
    fn sync_script_has_no_style_writes() {
        let s = page_sync_script(0.7, 1.1);
        assert!(s.contains("window.__stabledgeFitRequested = 0.7;"));
        assert!(s.contains("window.__stabledgeUserZoom = 1.1;"));
        assert!(s.contains("stabledge-zoom://user?z="));
        assert!(!s.contains("transform"));
        assert!(!s.contains("style.setProperty"));
    }
}
