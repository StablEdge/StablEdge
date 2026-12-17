//! 内嵌浏览器页面内的用户缩放：Ctrl+滚轮、Ctrl+= / Ctrl+- / Ctrl+0（ISSUE-0075 / 0053）。
//!
//! 子 WebView 关闭了原生缩放热键（Tauri 默认 `zoom_hotkeys_enabled(false)`），而且原生
//! `ZoomFactor` 会被 fit-to-width 脚本的实测宽度抵消：定宽页面放大后 `innerWidth` 变小，
//! fit 又按比例缩回去，等于没放大。所以用户缩放也放在页面里做：本脚本把倍率记在
//! `window.__stabledgeUserZoom`，fit 脚本（`helpers::browser_fit_zoom_script`）把它乘进
//! 最终 scale。倍率经站点自己的 `sessionStorage` 在同源导航间延续，关标签即失效；
//! 不写任何应用侧存储。
//!
//! 页面自己处理了的 Ctrl+滚轮 / 按键（`defaultPrevented`，如地图、在线文档）不接管。

/// 用户缩放下限。
pub(super) const BROWSER_USER_ZOOM_MIN: f64 = 0.3;
/// 用户缩放上限。
pub(super) const BROWSER_USER_ZOOM_MAX: f64 = 3.0;
/// 每档缩放步长（加减法，结果四舍五入到 0.01）。
pub(super) const BROWSER_USER_ZOOM_STEP: f64 = 0.1;
/// 累计多少像素的 Ctrl+滚轮算一档：鼠标一格约 100px，触控板捏合是小增量连发。
pub(super) const BROWSER_USER_ZOOM_WHEEL_PX: f64 = 100.0;

const BROWSER_USER_ZOOM_SCRIPT_TEMPLATE: &str = r#"
(() => {
  if (window.top !== window || window.__stabledgeUserZoomInstalled) return;
  window.__stabledgeUserZoomInstalled = true;
  const MIN = __MIN__;
  const MAX = __MAX__;
  const STEP = __STEP__;
  const WHEEL_PX = __WHEEL_PX__;
  const STORE = "__stabledge_user_zoom";
  const clamp = (value) => Math.min(MAX, Math.max(MIN, Math.round(value * 100) / 100));
  const restore = () => {
    try {
      const saved = Number(window.sessionStorage.getItem(STORE));
      return saved > 0 ? clamp(saved) : 1;
    } catch (_) {
      return 1;
    }
  };
  window.__stabledgeUserZoom = restore();

  const apply = (next) => {
    const value = clamp(next);
    if (value === window.__stabledgeUserZoom) return;
    window.__stabledgeUserZoom = value;
    try {
      if (value === 1) window.sessionStorage.removeItem(STORE);
      else window.sessionStorage.setItem(STORE, String(value));
    } catch (_) {}
    if (typeof window.__stabledgeFit === "function") window.__stabledgeFit();
  };

  let wheelDelta = 0;
  window.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || event.altKey || event.defaultPrevented) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    wheelDelta += event.deltaY * unit;
    const steps = Math.trunc(wheelDelta / WHEEL_PX);
    if (steps === 0) return;
    wheelDelta -= steps * WHEEL_PX;
    apply(window.__stabledgeUserZoom - steps * STEP);
  }, { passive: false });

  window.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
    let next = null;
    if (event.key === "=" || event.key === "+") next = window.__stabledgeUserZoom + STEP;
    else if (event.key === "-" || event.key === "_") next = window.__stabledgeUserZoom - STEP;
    else if (event.key === "0") next = 1;
    if (next === null) return;
    event.preventDefault();
    apply(next);
  });
})();
"#;

/// 用户缩放注入脚本（常量替换进模板，脚本与 Rust 共用同一组上下限 / 步长）。
pub(super) fn browser_user_zoom_script() -> String {
    BROWSER_USER_ZOOM_SCRIPT_TEMPLATE
        .replace("__MIN__", &BROWSER_USER_ZOOM_MIN.to_string())
        .replace("__MAX__", &BROWSER_USER_ZOOM_MAX.to_string())
        .replace("__STEP__", &BROWSER_USER_ZOOM_STEP.to_string())
        .replace("__WHEEL_PX__", &BROWSER_USER_ZOOM_WHEEL_PX.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_zoom_script_embeds_limits_and_leaves_no_placeholder() {
        let script = browser_user_zoom_script();
        assert!(!script.contains("__MIN__") && !script.contains("__WHEEL_PX__"));
        assert!(script.contains("const MIN = 0.3;"));
        assert!(script.contains("const MAX = 3;"));
        assert!(script.contains("const STEP = 0.1;"));
        assert!(script.contains("const WHEEL_PX = 100;"));
        // 页面已处理的 Ctrl+滚轮不接管；倍率变化后交给 fit 脚本统一落样式。
        assert!(script.contains("event.defaultPrevented"));
        assert!(script.contains("window.__stabledgeFit()"));
    }
}
