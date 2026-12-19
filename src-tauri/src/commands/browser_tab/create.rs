use super::helpers::{
    apply_browser_theme, apply_committed_page_background, browser_page_init_script,
    focus_browser_webview, op_err, redact_url, to_physical,
};
use super::preview_nav::{
    current_page, decide_in_callback, mark_host_navigation, prepare_tab_url, record_page,
    spawn_redirect, string_for_frontend, url_for_frontend, CurrentPage, NavDecision,
};
use super::reload::{navigate_if_diverged, navigate_or_reload};
use super::{nav_cdp, nav_log, BrowserTabBounds};
use crate::agent_browser::offscreen_capture;
use crate::commands::{browser_webview_env::with_browser_profile, error::CommandResult};
use crate::ipc::constants::{events, windows as win_labels};
use crate::ipc::payloads::{
    BrowserTabDownloadedPayload, BrowserTabNavigatedPayload, BrowserTabOpenRequestedPayload,
    BrowserTabTitleChangedPayload,
};
use crate::state::AppState;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, Rect, State, WebviewUrl};

/// 创建（或复用）一个内嵌浏览器标签 WebView 并定位到 `bounds` 后显示。
///
/// 若同 `tab_id` 的 WebView 已存在（前端重复请求 / 会话恢复重入）：复用实例，
/// 仅重定位 + 导航（同 URL 则强制刷新）+ 显示，不重建——保留 hot 标签页面状态。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_create(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    url: String,
    bounds: BrowserTabBounds,
    dark: bool,
    identity_id: Option<String>,
) -> CommandResult<()> {
    const OP: &str = "browser_tab_create";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let parsed = super::helpers::parse_allowed_url(OP, &url)?;
    // file: 先过工作区范围校验，再升级成预览 URL（Agent 标签保持 file:）。
    let parsed = prepare_tab_url(OP, &state, &tab_id, parsed).await?;
    let label = state
        .browser_tab_label(&tab_id)
        .ok_or_else(|| op_err(OP, "account scope is switching"))?;
    // 默认身份也必须绑定当前 user_root，禁止复用主窗口共享 WebView2 环境。
    // 页内新开的标签由前端传来源标签的身份（BrowserTabBody），登录态才能跟着走；
    // 未传（用户手动开的标签、旧会话恢复）时用默认身份。
    let identity_id = identity_id
        .unwrap_or_else(|| crate::commands::browser_identity::DEFAULT_IDENTITY_ID.into());
    crate::commands::browser_identity::validate_identity_id(&identity_id)?;
    let identity_data_dir = if identity_id == crate::commands::browser_identity::DEFAULT_IDENTITY_ID
    {
        crate::commands::browser_profile::ensure_default_profile_ready(
            &state.config_dir,
            &state.user_root(),
        )?
    } else {
        let path = state.browser_identities_dir().join(&identity_id);
        std::fs::create_dir_all(&path)
            .map_err(|e| op_err(OP, format!("create identity data directory failed: {e}")))?;
        path
    };
    let (phys_pos, phys_size) = to_physical(&bounds);
    {
        let mut agent_browser = state.agent_browser.write().await;
        agent_browser.note_browser_tab_profile(&tab_id, identity_data_dir.clone());
        agent_browser.note_visibility(&tab_id, true);
    }

    if let Some(webview) = app.get_webview(&label) {
        let rect = Rect {
            position: phys_pos.into(),
            size: phys_size.into(),
        };
        // 正在屏幕外截图时只记下位置和「要显示」，截完由恢复步骤落实。
        let deferred = offscreen_capture::defer_show(&label, rect);
        if !deferred {
            webview
                .set_bounds(rect)
                .map_err(|e| op_err(OP, e.to_string()))?;
        }
        let reloaded = navigate_or_reload(OP, &webview, &parsed)?;
        if !deferred {
            webview.show().map_err(|e| op_err(OP, e.to_string()))?;
        }
        apply_browser_theme(OP, label.as_str(), &webview, dark);
        focus_browser_webview(OP, label.as_str(), &webview);
        tracing::info!(
            target: "stabledge::browser_tab",
            op = OP, label = label.as_str(), url = %redact_url(&parsed), reused = true, reloaded,
            identity_id = identity_id.as_str(),
            "reuse existing browser webview"
        );
        return Ok(());
    }

    let window = app
        .get_window(win_labels::MAIN)
        .ok_or_else(|| op_err(OP, "main window not found"))?;
    // Tauri 仍会注入 IPC：宿主命令由 `plugin/window/guard.rs` 统一拒绝，WebMessage 由
    // `app_lifecycle/webview_ipc_lockdown.rs` 关闭；导航、标题、新窗口与下载只走原生回调。
    let nav_app = app.clone();
    let nav_tab = tab_id.clone();
    let nav_user_root = state.user_root();
    let nav_fs_guard = state.fs_guard.clone();
    let nav_label = label.clone();
    let nav_page = CurrentPage::default();
    let load_page = nav_page.clone();
    #[cfg(target_os = "macos")]
    let (load_app, load_tab) = (app.clone(), tab_id.clone());
    let title_app = app.clone();
    let title_tab = tab_id.clone();
    let open_app = app.clone();
    let open_tab = tab_id.clone();
    let open_label = label.clone();
    let open_identity = identity_id.clone();
    let scripted_dl_app = app.clone();
    let scripted_dl_tab = tab_id.clone();
    let scripted_dl_user_root = state.user_root();
    let login_detect_app = app.clone();
    let login_detect_tab = tab_id.clone();
    let dl_app = app.clone();
    let dl_tab = tab_id.clone();
    let dl_user_root = state.user_root();
    // 网页用浏览器默认白（不透宿主深底），只有宿主 about:blank 首帧跟主题防白闪。
    let tab_background = crate::commands::browser_theme::tab_background_color(dark, &parsed);
    let mut builder = WebviewBuilder::new(label.as_str(), WebviewUrl::External(parsed.clone()))
        .background_color(tab_background)
        .initialization_script(browser_page_init_script())
        // 主题脚本在页面脚本前注入，保证首屏按应用主题渲染。
        .initialization_script(crate::commands::browser_theme::theme_sync_script(dark))
        .initialization_script(crate::commands::browser_theme::blank_page_theme_script(
            dark,
        ))
        .initialization_script(crate::commands::browser_login_detect::login_detect_script())
        .on_navigation(move |target| {
            if crate::commands::browser_download::spawn_scripted_download_if_requested(
                &nav_app,
                nav_user_root.clone(),
                nav_tab.clone(),
                target,
            ) {
                return false;
            }
            // macOS：页内用户缩放信令（§76），改原生 pageZoom 后拦下这次伪导航。
            #[cfg(target_os = "macos")]
            if let Some(user) = super::zoom_macos::parse_signal(target) {
                if let (Some(user), Some(webview)) = (user, nav_app.get_webview(&nav_label)) {
                    let native = super::zoom_macos::set_user(&nav_label, user);
                    tauri::async_runtime::spawn(async move {
                        let _ = webview.set_zoom(native);
                    });
                }
                return false;
            }
            // 页内链接不经创建 / navigate 命令：file: 目标在此补做 scope 校验并改走预览协议，
            // 预览 URL 只放行宿主发起或预览页内的跳转。
            let current = current_page(&nav_page);
            match decide_in_callback(
                OP,
                &nav_tab,
                &nav_label,
                &nav_fs_guard,
                current.as_ref(),
                target,
            ) {
                NavDecision::Allow => {}
                NavDecision::Deny => return false,
                NavDecision::Redirect(preview) => {
                    spawn_redirect(OP, nav_app.get_webview(&nav_label), preview);
                    return false;
                }
            }
            // 路径与参数名入日志（不记参数值），同一标签的快速连跳合并，便于看出登录死循环。
            nav_log::navigating(OP, &nav_tab, target);
            // macOS：WKWebView 对 iframe 导航也走这个回调（WebView2 的 NavigationStarting 只有主框架），
            // 在这里回传会把地址栏 / 历史改成 iframe 地址；改由 on_page_load（只有主框架）回传（§76）。
            #[cfg(not(target_os = "macos"))]
            let _ = nav_app.emit_to(
                win_labels::MAIN,
                events::BROWSER_TAB_NAVIGATED,
                BrowserTabNavigatedPayload {
                    tab_id: nav_tab.clone(),
                    url: url_for_frontend(OP, target),
                },
            );
            true
        })
        .on_new_window(move |target, _features| {
            if crate::commands::browser_download::spawn_scripted_download_if_requested(
                &scripted_dl_app,
                scripted_dl_user_root.clone(),
                scripted_dl_tab.clone(),
                &target,
            ) {
                return NewWindowResponse::Deny;
            }
            if crate::commands::browser_login_detect::emit_login_form_detected_if_requested(
                &login_detect_app,
                &login_detect_tab,
                &target,
            ) {
                return NewWindowResponse::Deny;
            }
            let Some(open_url) = super::helpers::resolve_new_tab_url(&target) else {
                tracing::warn!(
                    target: "stabledge::browser_tab",
                    op = OP, parent_label = open_label.as_str(), url = %redact_url(&target),
                    "browser webview new window request dropped: scheme not allowed"
                );
                return NewWindowResponse::Deny;
            };
            // 记下来源标签与身份：前端随后按 URL 建标签时，创建日志据此写出 opener；
            // `via` 区分宿主脚本伪 scheme 与页面自己的 window.open / target=_blank。
            nav_log::new_window(OP, &open_tab, &open_identity, &target, &open_url);
            let _ = open_app.emit_to(
                win_labels::MAIN,
                events::BROWSER_TAB_OPEN_REQUESTED,
                BrowserTabOpenRequestedPayload {
                    tab_id: open_tab.clone(),
                    url: string_for_frontend(OP, open_url),
                },
            );
            NewWindowResponse::Deny
        })
        .on_page_load(move |webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                record_page(&load_page, payload.url());
                apply_committed_page_background(OP, &webview, payload.url());
            }
            // macOS：主框架导航开始 / 完成（完成时是重定向后的最终地址）回传前端，同地址前端幂等。
            #[cfg(target_os = "macos")]
            {
                let _ = load_app.emit_to(
                    win_labels::MAIN,
                    events::BROWSER_TAB_NAVIGATED,
                    BrowserTabNavigatedPayload {
                        tab_id: load_tab.clone(),
                        url: url_for_frontend(OP, payload.url()),
                    },
                );
            }
        })
        .on_document_title_changed(move |_webview, title| {
            let _ = title_app.emit_to(
                win_labels::MAIN,
                events::BROWSER_TAB_TITLE_CHANGED,
                BrowserTabTitleChangedPayload {
                    tab_id: title_tab.clone(),
                    title,
                },
            );
        })
        .on_download(move |_webview, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    match crate::commands::browser_download::plan_download_path(&dl_user_root, &url)
                    {
                        Ok(path) => {
                            tracing::info!(
                                target: "stabledge::browser_tab",
                                op = OP, tab_id = dl_tab.as_str(), url = %redact_url(&url),
                                "browser download starting"
                            );
                            *destination = path;
                        }
                        Err(e) => {
                            tracing::warn!(
                                target: "stabledge::browser_tab",
                                op = OP, tab_id = dl_tab.as_str(), error = %e,
                                "resolve download path failed; using webview default"
                            );
                        }
                    }
                }
                DownloadEvent::Finished { url, path, success } => {
                    let (path_str, file_name) = match &path {
                        Some(p) => (
                            p.to_string_lossy().to_string(),
                            p.file_name()
                                .map(|n| n.to_string_lossy().to_string())
                                .unwrap_or_default(),
                        ),
                        None => (String::new(), String::new()),
                    };
                    tracing::info!(
                        target: "stabledge::browser_tab",
                        op = OP, tab_id = dl_tab.as_str(), url = %redact_url(&url), success,
                        "browser download finished"
                    );
                    let _ = dl_app.emit_to(
                        win_labels::MAIN,
                        events::BROWSER_TAB_DOWNLOADED,
                        BrowserTabDownloadedPayload {
                            tab_id: dl_tab.clone(),
                            path: path_str,
                            file_name,
                            success,
                        },
                    );
                }
                _ => {}
            }
            true
        });
    builder = with_browser_profile(builder, identity_data_dir);
    // macOS：WKWebView 不认 data_directory，自建身份改绑独立 WKWebsiteDataStore（§81）。
    #[cfg(target_os = "macos")]
    let builder = crate::commands::browser_identity::store_macos::apply(builder, &identity_id);
    #[cfg(not(windows))]
    let builder =
        builder.initialization_script(crate::commands::browser_context_menu::context_menu_script());
    // macOS WKWebView 默认 UA 被站点风控误判，覆盖成完整 Safari UA（见常量注释）。
    #[cfg(target_os = "macos")]
    let builder = builder.user_agent(super::constants::MACOS_BROWSER_USER_AGENT);
    // 上方复用检查与这里之间隔着多个 await，同一 tab 的两路并发创建都可能穿过检查；
    // 后到者在此撞上同名 label 时改按复用处理，不把竞态暴露成"页面加载失败"。
    // 先到者可能带着另一个 URL，这里重定位 + 显示，并在当前 URL 与目标不同时导航过去。
    mark_host_navigation(&label, &parsed);
    if let Err(e) = window.add_child(builder, phys_pos, phys_size) {
        let Some(webview) = app.get_webview(&label) else {
            return Err(op_err(OP, e.to_string()));
        };
        let rect = Rect {
            position: phys_pos.into(),
            size: phys_size.into(),
        };
        let deferred = offscreen_capture::defer_show(&label, rect);
        if !deferred {
            webview
                .set_bounds(rect)
                .map_err(|e| op_err(OP, e.to_string()))?;
        }
        let navigated = navigate_if_diverged(OP, &webview, &parsed)?;
        if !deferred {
            webview.show().map_err(|e| op_err(OP, e.to_string()))?;
        }
        tracing::info!(
            target: "stabledge::browser_tab",
            op = OP, label = label.as_str(), url = %redact_url(&parsed), reused = true, navigated,
            identity_id = identity_id.as_str(),
            "concurrent create lost the race; reusing browser webview"
        );
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&label) {
        apply_browser_theme(OP, label.as_str(), &webview, dark);
        focus_browser_webview(OP, label.as_str(), &webview);
        crate::commands::browser_native_menu::install_context_menu(
            &webview,
            app.clone(),
            state.user_root(),
            tab_id.clone(),
        );
        // 文档响应诊断（状态码、Location、Set-Cookie 名与被拒原因，不记值），只装在新建的
        // WebView 上；装不上只记 warn，不影响标签。
        nav_cdp::install(&webview, tab_id.clone());
    }
    // 页内新开的标签在这里认领来源（opener 与来源身份），认领不到记 none。
    nav_log::created(OP, label.as_str(), &parsed, &identity_id);
    Ok(())
}
