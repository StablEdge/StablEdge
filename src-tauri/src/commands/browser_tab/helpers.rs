use super::constants::{ALLOWED_URL_SCHEMES, BROWSER_NAV_INTERCEPT_SCRIPT_TEMPLATE, FILE_SCHEME};
pub(super) use super::page_background::apply_committed_page_background;
use super::{codes, BrowserTabBounds};
use crate::commands::error::SerializableError;
use crate::ipc::constants::windows as win_labels;
use crate::security::FileSecurityGuard;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize};
use url::Url;

pub(super) fn browser_nav_intercept_script() -> String {
    BROWSER_NAV_INTERCEPT_SCRIPT_TEMPLATE
        .replace(
            "__STABLEDGE_DOWNLOAD_SCHEME__",
            crate::commands::browser_download::SCRIPTED_DOWNLOAD_SCHEME,
        )
        .replace(
            "__STABLEDGE_LOGIN_DETECT_SCHEME__",
            crate::commands::browser_login_detect::LOGIN_DETECT_SCHEME,
        )
        .replace(
            "__STABLEDGE_OPEN_SCHEME__",
            crate::commands::browser_open::OPEN_TAB_SCHEME,
        )
}

/// 子 WebView 的页面初始化脚本：新标签拦截 + 用户缩放（两段互不依赖的 IIFE）。
pub(super) fn browser_page_init_script() -> String {
    let zoom = super::user_zoom::browser_user_zoom_script();
    format!("{}\n{zoom}", browser_nav_intercept_script())
}

/// `on_new_window` 收到的目标 → 应在编辑器内新开标签的真实 URL。
///
/// 解开 `stabledge-open://tab?url=...` 包装后，只放行 [`ALLOWED_URL_SCHEMES`]
/// 里的 scheme；宿主伪 scheme（被脚本包装、或站点脚本直接 `window.open` 了
/// 未知 scheme）返回 `None`，调用方 Deny 且不通知前端，避免前端凭一个打不开的
/// URL 新建标签。
pub(super) fn resolve_new_tab_url(target: &url::Url) -> Option<String> {
    let raw = crate::commands::browser_open::resolve_open_tab_url(target)
        .unwrap_or_else(|| target.to_string());
    let parsed = url::Url::parse(&raw).ok()?;
    ALLOWED_URL_SCHEMES
        .contains(&parsed.scheme())
        .then_some(raw)
}

pub(super) fn op_err(op: &'static str, message: impl Into<String>) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}: {}", message.into()))
}

/// 把前端下发的物理像素 bounds 收敛为整数位置 + 尺寸。
///
/// 内嵌（unstable 多 WebView）子视图在 Windows 高 DPI 下对 `LogicalPosition`/
/// `LogicalSize` 的换算不可靠，故全链路使用物理像素。CSS→物理的换算由前端
/// `devicePixelRatio` 完成，此处只做取整。
pub(super) fn to_physical(bounds: &BrowserTabBounds) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let pos = PhysicalPosition::new(bounds.x.round() as i32, bounds.y.round() as i32);
    let size = PhysicalSize::new(
        bounds.width.round().max(0.0) as u32,
        bounds.height.round().max(0.0) as u32,
    );
    (pos, size)
}

/// 解析并校验 URL scheme 落在白名单内。
pub(super) fn parse_allowed_url(op: &'static str, raw: &str) -> Result<Url, SerializableError> {
    let url = Url::parse(raw).map_err(|e| op_err(op, format!("invalid url: {e}")))?;
    let scheme = url.scheme();
    if !ALLOWED_URL_SCHEMES.contains(&scheme) {
        return Err(op_err(op, format!("scheme `{scheme}` not allowed")));
    }
    Ok(url)
}

/// 对 `file:` URL 强制工作区 scope 校验（本地预览只允许工作区内路径）。
pub(super) async fn ensure_file_url_in_scope(
    op: &'static str,
    state: &AppState,
    url: &Url,
) -> Result<(), SerializableError> {
    if url.scheme() != FILE_SCHEME {
        return Ok(());
    }
    let guard = state.fs_guard.read().await;
    check_file_url_in_scope(&guard, url).map_err(|e| op_err(op, e))
}

/// [`ensure_file_url_in_scope`] 的同步判定核心，供 `on_navigation` 等同步回调共用。
///
/// 非 `file:` 一律放行；`file:` 必须能转成本地路径且经
/// [`FileSecurityGuard::validate_path`] 校验落在工作区 scope 内。`Err` 为拒绝原因。
pub(super) fn check_file_url_in_scope(guard: &FileSecurityGuard, url: &Url) -> Result<(), String> {
    if url.scheme() != FILE_SCHEME {
        return Ok(());
    }
    let path = url
        .to_file_path()
        .map_err(|_| "invalid file url".to_string())?;
    guard
        .validate_path(&path.to_string_lossy())
        .map(|_| ())
        .map_err(|e| format!("local path rejected: {e}"))
}

/// 页内跳转（`on_navigation`）的同步 scope 闸门：越界的 `file:` 目标返回 `false`。
///
/// 回调跑在 UI 线程、不能 await，故用 `try_read`：守卫正被写者（工作区切换 /
/// 账号切换）短暂持有时按拒绝处理（fail-closed），用户重试即可。非 `file:` 不取锁。
pub(super) fn navigation_target_in_scope(
    op: &'static str,
    tab_id: &str,
    fs_guard: &tokio::sync::RwLock<FileSecurityGuard>,
    target: &Url,
) -> bool {
    if target.scheme() != FILE_SCHEME {
        return true;
    }
    // 拒绝原因里带完整本地路径，日志只记是否因锁忙拒绝，URL 走 redact_url 脱敏。
    let (allowed, guard_busy) = match fs_guard.try_read() {
        Ok(guard) => (check_file_url_in_scope(&guard, target).is_ok(), false),
        Err(_) => (false, true),
    };
    if !allowed {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, tab_id = tab_id, url = %redact_url(target), guard_busy,
            "browser webview navigation blocked: file target outside workspace scope"
        );
    }
    allowed
}

/// URL 日志脱敏：只保留 scheme + host(+port)，丢弃敏感正文。
pub(super) fn redact_url(url: &Url) -> String {
    match url.host_str() {
        Some(host) => match url.port() {
            Some(port) => format!("{}://{host}:{port}", url.scheme()),
            None => format!("{}://{host}", url.scheme()),
        },
        None => format!("{}:<opaque>", url.scheme()),
    }
}

pub(super) fn focus_browser_webview(op: &'static str, label: &str, webview: &tauri::Webview) {
    if let Err(e) = webview.set_focus() {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = label, error = %e,
            "focus browser webview failed"
        );
    }
}

/// 无活动浏览器标签时，把 OS 焦点显式交还主 WebView。
pub(super) async fn restore_main_focus_if_no_browser(
    op: &'static str,
    app: &AppHandle,
    state: &AppState,
) {
    if state
        .agent_browser
        .read()
        .await
        .active_browser_tab()
        .is_some()
    {
        return;
    }
    let Some(main) = app.get_webview(win_labels::MAIN) else {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op,
            "main webview missing while restoring focus"
        );
        return;
    };
    if let Err(e) = main.set_focus() {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, error = %e,
            "restore focus to main webview failed"
        );
    }
}

pub(super) fn apply_browser_theme(
    op: &'static str,
    label: &str,
    webview: &tauri::Webview,
    dark: bool,
) {
    super::page_background::apply_tab_background(op, label, webview, dark);
    if let Err(e) = crate::commands::browser_theme::apply_native_theme(webview, dark) {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = label, error = %e,
            "apply native browser theme failed"
        );
    }
    if let Err(e) = webview.eval(crate::commands::browser_theme::theme_sync_script(dark)) {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = label, error = %e,
            "apply browser theme shim failed"
        );
    }
    if let Err(e) = webview.eval(crate::commands::browser_theme::blank_page_theme_script(
        dark,
    )) {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, label = label, error = %e,
            "apply blank browser page theme failed"
        );
    }
}

/// 页面级 fit-to-width 缩放脚本。
///
/// 最终 scale = fit 系数 × 用户缩放（`window.__stabledgeUserZoom`，见 `user_zoom`）。
/// 脚本把逻辑挂在 `window.__stabledgeFit` 上，用户缩放变化时页内直接重算。
/// 只有确实需要缩放（`|scale - 1| >= 0.001`）时才往站点 `<html>` / `<body>` 写内联
/// `!important` 样式；分栏够宽且未缩放时仅清掉上次写入的属性就返回，不给第三方页面
/// 留下任何宿主样式（`max-width: none` / `transform-origin` 等会改变站点自己的
/// 居中与定位布局）。
///
/// 缩放时 body 宽度取 `100/scale %`：body 若是 content-box 且带左右 padding / margin
/// （如 example.com 的 `padding: 0 2em`），实际占宽会超出分栏、右侧被裁，所以同时把 body
/// 改成 border-box 并清掉左右 margin；reset 里同步移除这几项。
pub(super) fn browser_fit_zoom_script(factor: f64) -> String {
    format!(
        r#"
(() => {{
  window.__stabledgeFitRequested = {factor};
  window.__stabledgeFit = () => {{
    const requested = window.__stabledgeFitRequested || 1;
    const user = window.__stabledgeUserZoom || 1;
    const MIN_ZOOM = 0.2;
    const BODY_BOX_SIZING = "border-box";
    const BODY_INLINE_MARGIN = "0";
    const root = document.documentElement;
    if (!root) return;
    const body = document.body;

    const reset = (node) => {{
      if (!node) return;
      node.style.removeProperty("zoom");
      node.style.removeProperty("width");
      node.style.removeProperty("min-width");
      node.style.removeProperty("max-width");
      node.style.removeProperty("transform");
      node.style.removeProperty("transform-origin");
      node.style.removeProperty("overflow-x");
      node.style.removeProperty("box-sizing");
      node.style.removeProperty("margin-left");
      node.style.removeProperty("margin-right");
    }};
    reset(root);
    reset(body);

    const viewport = Math.max(1, window.innerWidth || root.clientWidth || 1);
    const naturalWidth = Math.max(
      viewport,
      root.scrollWidth || 0,
      root.offsetWidth || 0,
      body ? body.scrollWidth || 0 : 0,
      body ? body.offsetWidth || 0 : 0
    );
    const measured = viewport / naturalWidth;
    const fit = Math.min(1, Math.max(MIN_ZOOM, Math.min(requested, measured)));
    const scale = Math.max(MIN_ZOOM, fit * user);
    if (Math.abs(scale - 1) < 0.001) return;
    const inverseWidth = `${{100 / scale}}%`;

    root.style.setProperty("width", "100%", "important");
    root.style.setProperty("min-width", "100%", "important");
    root.style.setProperty("overflow-x", "hidden", "important");
    if (body) {{
      body.style.setProperty("width", inverseWidth, "important");
      body.style.setProperty("min-width", inverseWidth, "important");
      body.style.setProperty("max-width", "none", "important");
      body.style.setProperty("transform", `scale(${{scale}})`, "important");
      body.style.setProperty("transform-origin", "0 0", "important");
      body.style.setProperty("overflow-x", "hidden", "important");
      body.style.setProperty("box-sizing", BODY_BOX_SIZING, "important");
      body.style.setProperty("margin-left", BODY_INLINE_MARGIN, "important");
      body.style.setProperty("margin-right", BODY_INLINE_MARGIN, "important");
    }}
  }};
  window.__stabledgeFit();
}})();
"#
    )
}
