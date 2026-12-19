use super::helpers::{
    apply_browser_theme, browser_fit_zoom_script, focus_browser_webview, op_err, parse_allowed_url,
    redact_url, restore_main_focus_if_no_browser, to_physical,
};
use super::preview_nav::{history_step, prepare_tab_url};
use super::BrowserTabBounds;
use crate::agent_browser::offscreen_capture;
use crate::commands::error::CommandResult;
use crate::ipc::constants::windows as win_labels;
use crate::state::AppState;
use base64::Engine;
use std::collections::HashSet;
use tauri::{AppHandle, Manager, Rect, State};

/// 重定位 / 调整内嵌浏览器标签 WebView 的逻辑像素区域（前端 ResizeObserver /
/// 滚动 / 分栏拖拽时同步）。WebView 不存在（冷标签）时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_set_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    bounds: BrowserTabBounds,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_set_bounds";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        let (phys_pos, phys_size) = to_physical(&bounds);
        let rect = Rect {
            position: phys_pos.into(),
            size: phys_size.into(),
        };
        // 隐藏标签正在屏幕外截图：先记下，截完按最后一次请求恢复。
        if offscreen_capture::defer_bounds(&label, rect) {
            return Ok(());
        }
        webview
            .set_bounds(rect)
            .map_err(|e| op_err(OP, e.to_string()))?;
    }
    Ok(())
}

/// 调整内嵌浏览器标签 WebView 的页面缩放因子（fit-to-width 自适配）。
///
/// 子视图按 100% 渲染在固定矩形里，定宽/桌面版网页在窄分栏会被裁切（“只显示
/// 一半”）。前端按分栏 CSS 宽度算出缩放因子（窄于参考宽度则等比缩小、够宽保持
/// 1.0、绝不放大）后下发；宿主用页面级 CSS zoom + 扩宽根节点制造“虚拟布局宽度”，
/// 比单纯 WebView2 `ZoomFactor` 更能消除横向裁切。`factor` 仅做下界保护，避免
/// 传入 0/负值导致原生层异常。WebView 不存在（冷标签）时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_set_zoom(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    factor: f64,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_set_zoom";
    let _scope_guard = state.account_scope_write_lock.read().await;
    // 非法值回落到 1.0，避免高频 rAF 下发链路被偶发坏值打断。
    let safe = if factor.is_finite() && factor > 0.0 {
        factor
    } else {
        1.0
    };
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    // macOS：body transform 会破坏站点的固定定位弹窗（§76），改用 WKWebView 原生 pageZoom。
    #[cfg(target_os = "macos")]
    if let Some(webview) = app.get_webview(&label) {
        let (native, user) = super::zoom_macos::set_fit(&label, safe);
        webview
            .set_zoom(native)
            .map_err(|e| op_err(OP, e.to_string()))?;
        webview
            .eval(super::zoom_macos::page_sync_script(safe, user))
            .map_err(|e| op_err(OP, e.to_string()))?;
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&label) {
        // 原生 zoom 固定回 1.0，真正的适配由页面级脚本完成，避免叠乘。
        webview
            .set_zoom(1.0)
            .map_err(|e| op_err(OP, e.to_string()))?;
        webview
            .eval(browser_fit_zoom_script(safe))
            .map_err(|e| op_err(OP, e.to_string()))?;
    }
    Ok(())
}

/// 显示 / 隐藏内嵌浏览器标签 WebView（标签切换保活：隐藏不销毁实例）。
/// WebView 不存在时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_set_visible(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    visible: bool,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_set_visible";
    let _scope_guard = state.account_scope_write_lock.read().await;
    state
        .agent_browser
        .write()
        .await
        .note_visibility(&tab_id, visible);
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        if offscreen_capture::defer_visible(&label, visible) {
            return Ok(());
        }
        if visible {
            webview.show().map_err(|e| op_err(OP, e.to_string()))?;
            // show 也用于最大化/跨屏重排后的 overlay 恢复。此时 WebView2 controller
            // 可能仍在重绑父窗口，立即 set_focus 会触发 E_INVALIDARG；用户点击网页时
            // WebView2 会自然获焦，因此显隐恢复不应强制抢焦点。
        } else {
            webview.hide().map_err(|e| op_err(OP, e.to_string()))?;
            restore_main_focus_if_no_browser(OP, &app, state.inner()).await;
        }
    }
    Ok(())
}

/// 捕获内嵌浏览器当前页面，供主 WebView 在原生子视图临时隐藏时无缝占位。
///
/// Windows 使用 WebView2 `CapturePreview`，不依赖桌面截图，也不会把菜单或其他
/// 窗口内容抓进来。WebView 尚未创建、已经回收或当前隐藏时返回 `None`。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_capture_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> CommandResult<Option<String>> {
    const OP: &str = "browser_tab_capture_preview";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    let Some(webview) = app.get_webview(&label) else {
        return Ok(None);
    };
    let data_url = crate::runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        let Some(png) = crate::agent_browser::capture::capture_png_if_visible(&webview)
            .map_err(|e| format!("capture preview failed: {e}"))?
        else {
            return Ok(None);
        };
        let image = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .map_err(|e| format!("decode preview failed: {e}"))?;
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80)
            .encode_image(&image)
            .map_err(|e| format!("encode preview failed: {e}"))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(jpeg);
        Ok(Some(format!("data:image/jpeg;base64,{encoded}")))
    })
    .await
    .map_err(|e| op_err(OP, format!("capture task failed: {e}")))?
    .map_err(|e| op_err(OP, e.to_string()))?;
    Ok(data_url)
}

/// 把内嵌浏览器标签 WebView 导航到新 URL（地址栏跳转 / 刷新）。
/// 请求 URL 与当前页完全相同（前端刷新 / 自动重载）时改为忽略缓存的强制刷新，
/// 见 [`super::reload::navigate_or_reload`]。
/// WebView 不存在时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_navigate(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    url: String,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_navigate";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let parsed = prepare_tab_url(OP, &state, &tab_id, parse_allowed_url(OP, &url)?).await?;
    state
        .agent_browser
        .write()
        .await
        .note_browser_tab_used(&tab_id);
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        let reloaded = super::reload::navigate_or_reload(OP, &webview, &parsed)?;
        tracing::info!(
            target: "stabledge::browser_tab",
            op = OP, label = label.as_str(), url = %redact_url(&parsed), reloaded,
            "navigate browser webview"
        );
    }
    Ok(())
}

/// 让内嵌浏览器标签执行原生 history.back()。WebView 不存在时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_go_back(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_go_back";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        history_step(OP, &webview, "window.history.back();")?;
        focus_browser_webview(OP, label.as_str(), &webview);
    }
    Ok(())
}

/// 让内嵌浏览器标签执行原生 history.forward()。WebView 不存在时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_go_forward(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_go_forward";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        history_step(OP, &webview, "window.history.forward();")?;
        focus_browser_webview(OP, label.as_str(), &webview);
    }
    Ok(())
}

/// 把应用当前明暗主题同步给内嵌浏览器标签子 WebView。
///
/// 子 WebView 加载外部站点不继承主窗口主题，默认按系统/WebView 主题渲染。这里对
/// hot WebView `eval` 一段脚本，设置 `color-scheme` / `<meta>` 并 shim
/// `matchMedia`，让支持 `prefers-color-scheme` 的网站跟随应用主题。脚本内容收口在
/// [`browser_theme::theme_sync_script`]，best-effort（纯 CSS 媒体查询覆盖不到，见
/// review log）。WebView 不存在（冷标签）时幂等成功。
///
/// [`browser_theme::theme_sync_script`]: crate::commands::browser_theme::theme_sync_script
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_set_theme(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    dark: bool,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_set_theme";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    if let Some(webview) = app.get_webview(&label) {
        apply_browser_theme(OP, label.as_str(), &webview, dark);
    }
    Ok(())
}

/// 销毁内嵌浏览器标签 WebView（关闭标签 / LRU 回收降级到 warm/cold）。
/// WebView 不存在时幂等成功。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_close(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_close";
    let _scope_guard = state.account_scope_write_lock.read().await;
    state.agent_browser.write().await.clear_tab(&tab_id);
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    #[cfg(target_os = "macos")]
    super::zoom_macos::forget(&label);
    if let Some(webview) = app.get_webview(&label) {
        webview.close().map_err(|e| op_err(OP, e.to_string()))?;
        tracing::info!(
            target: "stabledge::browser_tab",
            op = OP, label = label.as_str(),
            "closed browser webview"
        );
        restore_main_focus_if_no_browser(OP, &app, state.inner()).await;
    }
    Ok(())
}

/// 对账并关闭前端 store 中已不存在的浏览器 WebView。
///
/// React 卸载路径只做 hide 以保活，但主 WebView 卡顿 / 状态丢失时可能留下原生
/// child WebView。这里以宿主当前 WebView 列表为真源，关闭所有 `browser-tab-*`
/// 且不在 `active_tab_ids` 中的实例，避免出现“标签已消失但浏览器仍悬浮”的幽灵页。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_reconcile(
    app: AppHandle,
    state: State<'_, AppState>,
    active_tab_ids: Vec<String>,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_reconcile";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let generation = state
        .issue_account_scope_token()
        .ok_or_else(|| op_err(OP, "account scope is switching"))?
        .generation;
    state
        .agent_browser
        .write()
        .await
        .retain_active(&active_tab_ids);
    let active: HashSet<String> = active_tab_ids
        .into_iter()
        .map(|id| win_labels::browser_tab_label(generation, &id))
        .collect();

    let mut closed_any = false;
    for (label, webview) in app.webviews() {
        if !label.starts_with(win_labels::BROWSER_TAB_PREFIX) || active.contains(&label) {
            continue;
        }
        #[cfg(target_os = "macos")]
        super::zoom_macos::forget(&label);
        webview.close().map_err(|e| op_err(OP, e.to_string()))?;
        tracing::info!(
            target: "stabledge::browser_tab",
            op = OP, label = label.as_str(),
            "closed orphan browser webview"
        );
        closed_any = true;
    }
    if closed_any {
        restore_main_focus_if_no_browser(OP, &app, state.inner()).await;
    }
    Ok(())
}

/// 在系统默认浏览器中打开 URL（“在外部浏览器打开”工具条按钮）。
///
/// 只允许 `http` / `https`（外部浏览器打开 `data:` / `about:` 无意义且可能被
/// 用作本地诱导），其余 scheme 走 [`codes::OP_FAILED`] 拒绝。不涉及主窗口子
/// WebView，因此无需 `tab_id`。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_open_external(url: String) -> CommandResult<()> {
    const OP: &str = "browser_tab_open_external";
    let parsed = parse_allowed_url(OP, &url)?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(op_err(
            OP,
            format!("scheme `{}` not openable", parsed.scheme()),
        ));
    }
    crate::security::open_url(&parsed).map_err(|e| op_err(OP, e.to_string()))?;
    tracing::info!(
        target: "stabledge::browser_tab",
        op = OP, url = %redact_url(&parsed),
        "opened url in system browser"
    );
    Ok(())
}
