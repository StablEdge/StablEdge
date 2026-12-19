//! 内嵌浏览器标签的 **Chromium 原生右键菜单**集成（Windows / WebView2）。
//!
//! 通过 WebView2 `ICoreWebView2_11::add_ContextMenuRequested` 在**编辑器内嵌
//! 子 WebView**（`browser_tab_create` 创建的 `browser-tab-<uuid>`）的原生右键
//! 菜单顶部插入「保存到工作区」菜单项——这是浏览器级菜单定制，不是页面内
//! 注入的 DOM 自绘菜单；主窗口前端 WebView 不安装本处理器，不受影响。
//!
//! 菜单项按右键目标推导（[`save_menu_entries`] 纯逻辑，可单测）：
//! - 图片（`SourceUri`）→「保存图片到工作区」；
//! - 链接（`LinkUri`）→「保存链接网页到工作区」；
//! - 其余（页面空白 / 选中文本）→「保存当前网页到工作区」（`PageUri`）。
//!
//! 选中菜单项后经 [`spawn_workspace_download`] 走宿主下载（带页面 Referer），
//! 与注入式兜底菜单（非 Windows，见 `browser_context_menu`）共用同一落盘与
//! `browser_tab_downloaded` 事件语义。文案常量真相源在 `browser_menu_spec`。
//!
//! 非 Windows 平台本模块的 [`install_context_menu`] 为 no-op：WKWebView 没有
//! 等价的原生菜单定制回调，由注入脚本兜底。
//!
//! [`spawn_workspace_download`]: crate::commands::browser_download::spawn_workspace_download

use crate::commands::browser_menu_spec::{menu_label, BrowserSaveMenuTarget};
use std::path::PathBuf;
#[cfg(feature = "gui")]
use tauri::AppHandle;

#[cfg(windows)]
#[cfg(feature = "gui")]
use webview2_com::{
    take_pwstr, ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2ContextMenuRequestedEventArgs, ICoreWebView2Environment9,
        ICoreWebView2_11, ICoreWebView2_2, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR, COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND,
        COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE,
    },
};
#[cfg(windows)]
use windows_core::{Interface, BOOL, HSTRING, PWSTR};

#[cfg(windows)]
const LOG_TARGET: &str = "stabledge::browser_native_menu";

/// 宿主下载只支持的 URL 前缀；目标不在此列时不显示菜单项，避免注定失败的入口。
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const DOWNLOADABLE_URL_PREFIXES: &[&str] = &["http://", "https://"];

/// 根据右键目标推导应插入的「保存到工作区」菜单条目（纯逻辑，跨平台可测）。
///
/// 推导顺序：图片源 → 链接地址 → 兜底当前页面；最后按
/// [`DOWNLOADABLE_URL_PREFIXES`] 过滤掉宿主无法下载的目标（`javascript:` /
/// `data:` / `file:` 等）。
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn save_menu_entries(
    is_image: bool,
    source_uri: Option<String>,
    link_uri: Option<String>,
    page_uri: &str,
) -> Vec<(&'static str, String)> {
    let mut entries: Vec<(&'static str, String)> = Vec::new();
    if is_image {
        if let Some(source) = source_uri {
            entries.push((menu_label(BrowserSaveMenuTarget::Image), source));
        }
    }
    if let Some(link) = link_uri {
        entries.push((menu_label(BrowserSaveMenuTarget::Link), link));
    }
    if entries.is_empty() {
        entries.push((
            menu_label(BrowserSaveMenuTarget::Page),
            page_uri.to_string(),
        ));
    }
    entries.retain(|(_, url)| DOWNLOADABLE_URL_PREFIXES.iter().any(|p| url.starts_with(p)));
    entries
}

/// 在指定（内嵌浏览器）WebView 上安装原生右键菜单处理器。
///
/// best-effort：任何一步失败只记 warning，不影响浏览器标签生命周期——
/// 老版本 WebView2 Runtime 不支持 `ICoreWebView2_11` 时静默降级为原生默认菜单。
pub fn install_context_menu(
    webview: &tauri::Webview,
    app: AppHandle,
    user_root: PathBuf,
    tab_id: String,
) {
    #[cfg(windows)]
    {
        let log_tab = tab_id.clone();
        let outcome = webview.with_webview(move |platform| {
            let handler_tab = tab_id.clone();
            let handler =
                ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
                    let (Some(sender), Some(args)) = (sender, args) else {
                        return Ok(());
                    };
                    if let Err(e) =
                        unsafe { append_save_items(&sender, &args, &app, &user_root, &tab_id) }
                    {
                        tracing::warn!(
                            target: LOG_TARGET,
                            tab_id = tab_id.as_str(), error = %e,
                            "append native save menu items failed"
                        );
                    }
                    Ok(())
                }));
            // 注册 token 不保存：处理器生命周期与子 WebView 一致，销毁时随
            // COM 引用一并释放，无需中途反注册。
            let mut token = 0i64;
            let result = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_11>())
                    .and_then(|wv11| wv11.add_ContextMenuRequested(&handler, &mut token))
            };
            match result {
                Ok(()) => tracing::info!(
                    target: LOG_TARGET,
                    tab_id = handler_tab.as_str(),
                    "native context menu installed"
                ),
                Err(e) => tracing::warn!(
                    target: LOG_TARGET,
                    tab_id = handler_tab.as_str(), error = %e,
                    "install native context menu failed; fallback to default menu"
                ),
            }
        });
        if let Err(e) = outcome {
            tracing::warn!(
                target: LOG_TARGET,
                tab_id = log_tab.as_str(), error = %e,
                "with_webview for native context menu failed"
            );
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (webview, app, user_root, tab_id);
    }
}

/// 读取右键目标并把「保存到工作区」菜单项（+ 分隔线）插入原生菜单顶部。
///
/// # Safety
/// 仅可在 WebView2 的 `ContextMenuRequested` 回调内（主线程、COM 已初始化、
/// `sender` / `args` 在回调期内有效）调用。
#[cfg(windows)]
unsafe fn append_save_items(
    sender: &ICoreWebView2,
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
    app: &AppHandle,
    user_root: &std::path::Path,
    tab_id: &str,
) -> windows_core::Result<()> {
    let target = args.ContextMenuTarget()?;

    let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND::default();
    target.Kind(&mut kind)?;

    let mut page_uri = PWSTR::null();
    target.PageUri(&mut page_uri)?;
    let referer = take_pwstr(page_uri);

    let source_uri = if kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE {
        let mut has_source = BOOL::default();
        target.HasSourceUri(&mut has_source)?;
        if has_source.as_bool() {
            let mut source = PWSTR::null();
            target.SourceUri(&mut source)?;
            Some(take_pwstr(source))
        } else {
            None
        }
    } else {
        None
    };

    let mut has_link = BOOL::default();
    target.HasLinkUri(&mut has_link)?;
    let link_uri = if has_link.as_bool() {
        let mut link = PWSTR::null();
        target.LinkUri(&mut link)?;
        Some(take_pwstr(link))
    } else {
        None
    };

    let entries = save_menu_entries(
        kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE,
        source_uri,
        link_uri,
        &referer,
    );
    if entries.is_empty() {
        return Ok(());
    }

    let environment: ICoreWebView2Environment9 =
        sender.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
    let items = args.MenuItems()?;
    let mut index = 0u32;
    for (label, url) in entries {
        let item = environment.CreateContextMenuItem(
            &HSTRING::from(label),
            None::<&windows::Win32::System::Com::IStream>,
            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
        )?;
        let app = app.clone();
        let user_root = user_root.to_path_buf();
        let tab_id = tab_id.to_string();
        let referer = referer.clone();
        let on_selected = CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
            crate::commands::browser_download::spawn_workspace_download(
                &app,
                user_root.clone(),
                tab_id.clone(),
                url.clone(),
                Some(referer.clone()),
            );
            Ok(())
        }));
        let mut token = 0i64;
        item.add_CustomItemSelected(&on_selected, &mut token)?;
        items.InsertValueAtIndex(index, &item)?;
        index += 1;
    }
    let separator = environment.CreateContextMenuItem(
        &HSTRING::new(),
        None::<&windows::Win32::System::Com::IStream>,
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
    )?;
    items.InsertValueAtIndex(index, &separator)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::browser_menu_spec::{
        MENU_LABEL_SAVE_IMAGE, MENU_LABEL_SAVE_LINK, MENU_LABEL_SAVE_PAGE,
    };

    const PAGE: &str = "https://example.com/article";

    #[test]
    fn image_target_offers_image_and_optional_link() {
        // 图片包在链接里：两个菜单项都给。
        let entries = save_menu_entries(
            true,
            Some("https://cdn.example.com/cat.png".into()),
            Some("https://example.com/next".into()),
            PAGE,
        );
        assert_eq!(
            entries,
            vec![
                (
                    MENU_LABEL_SAVE_IMAGE,
                    "https://cdn.example.com/cat.png".into()
                ),
                (MENU_LABEL_SAVE_LINK, "https://example.com/next".into()),
            ]
        );
    }

    #[test]
    fn link_target_offers_link_entry_only() {
        let entries = save_menu_entries(false, None, Some("https://example.com/post".into()), PAGE);
        assert_eq!(
            entries,
            vec![(MENU_LABEL_SAVE_LINK, "https://example.com/post".into())]
        );
    }

    #[test]
    fn blank_target_falls_back_to_current_page() {
        let entries = save_menu_entries(false, None, None, PAGE);
        assert_eq!(entries, vec![(MENU_LABEL_SAVE_PAGE, PAGE.into())]);
    }

    #[test]
    fn non_http_targets_are_filtered_out() {
        // javascript: 链接被过滤后不回退页面项——避免误导用户"保存了链接"。
        let entries = save_menu_entries(false, None, Some("javascript:void(0)".into()), PAGE);
        assert!(entries.is_empty());
        // data: 页面（本地预览）上空白右键同样不给保存项。
        let entries = save_menu_entries(false, None, None, "data:text/html,hi");
        assert!(entries.is_empty());
    }
}
