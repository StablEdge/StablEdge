//! 网页窗口建窗：父窗口（系统标题栏、不加载应用前端）+ 独立子 WebView。
//!
//! 父窗口用 `WindowBuilder`（不是 `WebviewWindowBuilder`），所以 `plugin-window-*` 里没有壳页；
//! 子 WebView 用 `plugin-web-*` label，被 `guard` 拒绝全部命令。

use std::path::PathBuf;

#[cfg(feature = "gui")]
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
#[cfg(feature = "gui")]
use tauri::{
    AppHandle, LogicalPosition, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl, Window,
    WindowBuilder,
};

use super::super::builder::Placement;
use super::super::codes;
use super::super::spec::WindowSpec;
use super::notice::WebContext;
use super::policy::{self, WebScope};
use crate::commands::error::SerializableError;

/// 网页窗口子 WebView 的 WebView2 浏览器参数。
///
/// wry 在调用方不传参数时默认用
/// `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`（另按属性追加自动播放、
/// 代理参数），等于关掉 SmartScreen。网页窗口加载的是外部网页，需要 SmartScreen 的恶意站点与
/// 下载拦截，所以不沿用默认值：整串覆盖，只保留关掉迷你菜单与 PDF 迷你菜单的两项。覆盖后
/// wry 不再追加「无手势自动播放」，外部网页按 WebView2 默认的自动播放策略处理；本窗口不设代理。
///
/// WebView2 要求同一个用户数据目录下的所有 WebView 用同一组浏览器参数。网页窗口用的是
/// 每个插件独立的 `web/` 数据目录（`layout::plugin_web_data_dir`，只有这里用），不与主窗口或
/// 其它 WebView 共用；同一插件的多个网页窗口都用这个常量，参数一致，不会冲突。
const WEB_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI";

/// 建一个网页窗口需要的全部输入。
pub(super) struct WebBuild<'a> {
    pub context: WebContext,
    pub spec: &'a WindowSpec,
    pub placement: &'a Placement,
    pub scope: WebScope,
    pub start_url: url::Url,
    /// 按账号 + 插件隔离的浏览器数据目录（Windows 持久；其他平台不用，走非持久存储）。
    pub data_dir: PathBuf,
}

/// `title` 是宿主按起始地址合成的初始标题（`WebContext::initial_title`），不用 `spec.title`。
fn parent_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    spec: &WindowSpec,
    placement: &Placement,
) -> Result<Window, SerializableError> {
    let logical_w = f64::from(placement.size.width) / placement.scale;
    let logical_h = f64::from(placement.size.height) / placement.scale;
    // 网页窗口强制：系统标题栏、不透明、不置顶（与清单校验一致，运行时兜底）。
    let mut builder = WindowBuilder::new(app, label)
        .title(title)
        .inner_size(logical_w, logical_h)
        .min_inner_size(
            f64::from(spec.min_size.width),
            f64::from(spec.min_size.height),
        )
        .resizable(spec.resizable)
        .decorations(true)
        .transparent(false)
        .always_on_top(false)
        .skip_taskbar(!spec.taskbar)
        .focused(placement.focus)
        .visible(false);
    if let Some(max) = spec.max_size {
        builder = builder.max_inner_size(f64::from(max.width), f64::from(max.height));
    }
    let window = builder
        .build()
        .map_err(|error| codes::open_failed("build", error))?;
    // 不带 WebView 的原生父窗口也套应用图标；有主题窗口图标时用主题的。
    if let Some(icon) = crate::commands::ui_theme::window_icon::current_icon() {
        let _ = window.set_icon(icon);
    }
    Ok(window)
}

fn web_view(build: &WebBuild<'_>) -> Result<WebviewBuilder<tauri::Wry>, SerializableError> {
    let blank: url::Url = policy::BLANK_URL
        .parse()
        .map_err(|error| codes::open_failed("blank", error))?;
    let nav_scope = build.scope.clone();
    let nav_context = build.context.clone();
    let popup_scope = build.scope.clone();
    let popup_context = build.context.clone();
    let load_context = build.context.clone();
    let download_context = build.context.clone();
    let builder = WebviewBuilder::new(
        build.context.webview_label.as_str(),
        WebviewUrl::External(blank),
    )
    .auto_resize()
    .devtools(false)
    .zoom_hotkeys_enabled(false)
    .browser_extensions_enabled(false)
    .additional_browser_args(WEB_BROWSER_ARGS)
    .on_navigation(move |target| {
        // 这里导航还没提交，不写目标地址的标题：页面可以发起一个永远不提交的导航，让标题
        // 显示别人的域名而内容还是自己的。标题只在提交及之后写（见下面的 `on_page_load`）。
        #[cfg(not(target_os = "macos"))]
        let decision = policy::decide_main_frame(target.as_str(), &nav_scope);
        // macOS：WKWebView 对 iframe 导航也走这里（保护清单 §76、§88），按子框架规则判定：
        // 只多放行 about:srcdoc（主框架不会导航到它），其余与主框架同一套白名单。
        #[cfg(target_os = "macos")]
        let decision = policy::decide_frame_navigation(target.as_str(), &nav_scope);
        if !decision.allowed() {
            nav_context.on_blocked(target.to_string());
        }
        decision.allowed()
    })
    .on_new_window(move |target, _features| {
        // 弹窗一律拒绝；白名单内的链接（target=_blank）改为本窗口打开。
        if policy::decide_navigation(target.as_str(), &popup_scope).allowed() {
            popup_context.navigate_in_place(target);
        } else {
            popup_context.on_blocked(target.to_string());
        }
        NewWindowResponse::Deny
    })
    .on_page_load(move |_webview, payload| match payload.event() {
        PageLoadEvent::Started => load_context.on_page_started(payload.url()),
        PageLoadEvent::Finished => load_context.on_page_finished(payload.url()),
    })
    .on_download(move |_webview, event| {
        if let DownloadEvent::Requested { url, .. } = event {
            download_context.request_download(url);
        }
        false
    });
    Ok(platform_storage(builder, &build.data_dir))
}

#[cfg(windows)]
fn platform_storage(
    builder: WebviewBuilder<tauri::Wry>,
    data_dir: &std::path::Path,
) -> WebviewBuilder<tauri::Wry> {
    builder.data_directory(data_dir.to_path_buf())
}

/// macOS：14+ 按插件持久、更旧的系统非持久（保护清单 §88）。
#[cfg(target_os = "macos")]
fn platform_storage(
    builder: WebviewBuilder<tauri::Wry>,
    data_dir: &std::path::Path,
) -> WebviewBuilder<tauri::Wry> {
    super::platform_macos::platform_storage(builder, data_dir)
}

/// 其它平台：统一用非持久存储（仅编译验证）。
#[cfg(not(any(windows, target_os = "macos")))]
fn platform_storage(
    builder: WebviewBuilder<tauri::Wry>,
    _data_dir: &std::path::Path,
) -> WebviewBuilder<tauri::Wry> {
    builder.incognito(true)
}

/// 建父窗口 → 挂子 WebView（about:blank）→ 加固 → 导航到起始地址 → 摆位显示。
pub(super) fn build(build: WebBuild<'_>) -> Result<Window, SerializableError> {
    let app = build.context.app.clone();
    let label = build.context.parent_label.clone();
    let title = build.context.initial_title(&build.start_url);
    let window = parent_window(&app, &label, &title, build.spec, build.placement)?;
    let fail = |step: &str, error: &dyn std::fmt::Display| {
        let _ = window.destroy();
        codes::open_failed(step, error)
    };
    // macOS 的持久 store 由 WebKit 自己管理，目录只用来哈希标识，不必建。
    if cfg!(windows) {
        std::fs::create_dir_all(&build.data_dir).map_err(|error| fail("data_dir", &error))?;
    }
    let inner = window.inner_size().map_err(|error| fail("size", &error))?;
    let webview = match web_view(&build) {
        Ok(webview) => webview,
        Err(error) => {
            let _ = window.destroy();
            return Err(error);
        }
    };
    let child = window
        .add_child(
            webview,
            LogicalPosition::new(0.0, 0.0),
            inner.to_logical::<f64>(build.placement.scale),
        )
        .map_err(|error| fail("webview", &error))?;
    start(&child, &build).map_err(|error| fail("harden", &error))?;
    super::super::position::note_host_move(&label);
    let size = PhysicalSize::new(build.placement.size.width, build.placement.size.height);
    let origin = PhysicalPosition::new(build.placement.origin.x, build.placement.origin.y);
    window
        .set_size(Size::Physical(size))
        .and_then(|()| window.set_position(Position::Physical(origin)))
        .and_then(|()| window.show())
        .map_err(|error| fail("show", &error))?;
    if build.placement.focus {
        let _ = child.set_focus();
    }
    Ok(window)
}

/// 加固完成后才离开 about:blank。
#[cfg(windows)]
fn start(child: &tauri::Webview, build: &WebBuild<'_>) -> tauri::Result<()> {
    let hook_context = build.context.clone();
    let hook: super::platform_win::BlockedHook =
        std::sync::Arc::new(move |target| hook_context.on_blocked(target));
    let navigate_to = child.clone();
    let url = build.start_url.clone();
    super::platform_win::harden(child, build.scope.clone(), hook, move || {
        if let Err(error) = navigate_to.navigate(url) {
            tracing::warn!(%error, "plugin web start navigation failed");
        }
    })
}

/// macOS：拒摄像头 / 麦克风请求后再离开 about:blank（保护清单 §88）。
#[cfg(target_os = "macos")]
fn start(child: &tauri::Webview, build: &WebBuild<'_>) -> tauri::Result<()> {
    let navigate_to = child.clone();
    let url = build.start_url.clone();
    super::platform_macos::harden(child, move || {
        if let Err(error) = navigate_to.navigate(url) {
            tracing::warn!(%error, "plugin web start navigation failed");
        }
    })
}

/// 其它平台没有 WebView2 加固项（风险见方案 §3.1），直接导航。
#[cfg(not(any(windows, target_os = "macos")))]
fn start(child: &tauri::Webview, build: &WebBuild<'_>) -> tauri::Result<()> {
    child.navigate(build.start_url.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 网页窗口不再关 SmartScreen；迷你菜单与 PDF 迷你菜单仍关掉（与 wry 默认值一致）。
    #[test]
    fn browser_args_keep_smart_screen_enabled() {
        assert!(!WEB_BROWSER_ARGS.contains("msSmartScreenProtection"));
        assert!(WEB_BROWSER_ARGS.contains("msWebOOUI"));
        assert!(WEB_BROWSER_ARGS.contains("msPdfOOUI"));
    }
}
