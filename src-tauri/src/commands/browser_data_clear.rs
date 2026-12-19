//! 清除内嵌浏览器的缓存 / Cookie（"浏览历史"以外的两个清除维度）。
//!
//! 主窗口前端 localStorage 与浏览器站点 Profile 是两个独立数据域。本命令创建
//! 一个绑定当前账号 default identity 目录的隐藏临时 WebView，并仅在该 Profile
//! 上清理缓存/Cookie，绝不再借用主窗口 WebView。
//!
//! 历史记录清除是完全独立的维度，见 `commands::tap_data::browser_history_clear`
//! （SQLite 表，不经 WebView2）。
//!
//! Linux 上用户看网页有两处：编辑区里的内嵌网页标签（WebKitGTK）和专用 Chrome。这条命令在 Linux 上
//! 两份都清，各清各的，一份没清成不耽误另一份，都做完以后有一份没成就报失败：
//! - 内嵌网页标签那份照 Windows 的做法，建绑默认身份目录的隐藏临时视图，在它的数据管理器上清，
//!   见 `browser_data_clear_linux.rs`（和主窗口数据怎么分开的也写在那里）；
//! - 专用 Chrome 那份由 Chrome 自己清，做法和它清不到的东西见 `agent_browser/edge/shared_chrome_clear.rs`。
//!
//! 两份结果怎么并、各清哪几类在 `browser_data_clear_plan.rs`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, State};

#[cfg(target_os = "linux")]
#[path = "browser_data_clear_linux.rs"]
mod linux;
#[cfg(any(target_os = "linux", test))]
#[path = "browser_data_clear_plan.rs"]
mod plan;

pub mod codes {
    /// 清除缓存 / Cookie 失败的统一 code。
    pub const CLEAR_FAILED: &str = "BROWSER_DATA_CLEAR_FAILED";
}

/// 原生清除完成的等待上限（含 WebView2 / WebKitGTK 内部落盘 + 回调）。
#[cfg(any(windows, target_os = "linux"))]
const CLEAR_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Linux 上专用 Chrome 那份清不了的说明：这个构建里没有专用 Chrome（理论上不会发生）。
#[cfg(target_os = "linux")]
const NO_SHARED_CHROME: &str = "the shared browser window is not available";

/// 前端下发的清除维度勾选项。至少一项为 `true` 才会触发原生调用。
#[derive(Debug, Clone, Copy, Deserialize, Type)]
pub struct BrowserDataClearKinds {
    /// 磁盘缓存 + Cache Storage（页面静态资源缓存）。
    pub cache: bool,
    /// Cookie（登录态 / 会话态）。
    pub cookies: bool,
}

/// 清除当前账号 default identity Profile 的缓存 / Cookie；Linux 上另外再清专用 Chrome 那份。
#[tauri::command]
#[specta::specta]
pub async fn browser_data_clear(
    app: AppHandle,
    state: State<'_, AppState>,
    kinds: BrowserDataClearKinds,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "browser_data_clear";
    tracing::debug!(target: "stabledge::browser_data_clear", cmd = OP, cache = kinds.cache, cookies = kinds.cookies);

    if !kinds.cache && !kinds.cookies {
        return Ok(());
    }

    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    clear_profile_data(&app, &state, kinds).await?;

    tracing::info!(
        target: "stabledge::browser_data_clear",
        op = OP, cache = kinds.cache, cookies = kinds.cookies,
        "cleared browser cache/cookies"
    );
    Ok(())
}

/// Linux 上两份都清：先内嵌网页标签那份，再专用 Chrome 那份；两份结果并成一个返回。
#[cfg(target_os = "linux")]
async fn clear_profile_data(
    app: &AppHandle,
    state: &AppState,
    kinds: BrowserDataClearKinds,
) -> CommandResult<()> {
    let embedded = linux::clear_embedded_tabs(app, state, kinds).await;
    let chrome = clear_shared_chrome(state, kinds).await;
    plan::merge_outcomes(embedded, chrome)
        .map_err(|message| SerializableError::new(codes::CLEAR_FAILED, message))
}

/// 专用 Chrome 那份：开着就在它身上清，没开着就不带窗口起一次，清完关掉。
#[cfg(target_os = "linux")]
async fn clear_shared_chrome(state: &AppState, kinds: BrowserDataClearKinds) -> Result<(), String> {
    use crate::agent_browser::edge::shared_chrome_clear::SiteDataKinds;

    let chrome = state.agent_browser.read().await.shared_chrome();
    let Some(chrome) = chrome else {
        return Err(NO_SHARED_CHROME.to_string());
    };
    let kinds = SiteDataKinds {
        cookies: kinds.cookies,
        cache: kinds.cache,
    };
    let cleared = chrome.clear_site_data(kinds).await;
    cleared.map_err(|error| error.to_string())
}

/// 别的平台清内嵌浏览器那份：建一个绑定同一 Profile 的隐藏临时 WebView，在它上面清，清完关掉。
#[cfg(not(target_os = "linux"))]
async fn clear_profile_data(
    app: &AppHandle,
    state: &AppState,
    kinds: BrowserDataClearKinds,
) -> CommandResult<()> {
    let data_directory = crate::commands::browser_profile::ensure_default_profile_ready(
        &state.config_dir,
        &state.user_root(),
    )?;
    let webview = create_clearing_webview(app, state, data_directory)?;

    // 发起闭包不阻塞 UI 线程，走到这里时它已返回；超时后晚到的回调只会发送失败，
    // 不会与 close 交错。
    let result = clear_browsing_data(&webview, kinds);
    let _ = webview.close();
    result.map_err(|e| SerializableError::new(codes::CLEAR_FAILED, e))
}

/// 建一个绑定 `data_directory` 的隐藏临时 WebView：同一目录拿到的是内嵌浏览器标签那一份数据。
fn create_clearing_webview(
    app: &AppHandle,
    state: &AppState,
    data_directory: std::path::PathBuf,
) -> CommandResult<tauri::Webview> {
    use crate::commands::browser_webview_env::hidden_utility_builder;
    use crate::ipc::constants::windows as win_labels;
    use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewUrl};

    let window = app
        .get_window(win_labels::MAIN)
        .ok_or_else(|| SerializableError::new(codes::CLEAR_FAILED, "main window not found"))?;
    let label = format!(
        "{}{}-{}",
        win_labels::BROWSER_CLEAR_PREFIX,
        state
            .issue_account_scope_token()
            .map(|token| token.generation)
            .unwrap_or(0),
        uuid::Uuid::new_v4()
    );
    let blank_url = "about:blank".parse().map_err(|error| {
        SerializableError::new(codes::CLEAR_FAILED, format!("parse blank URL: {error}"))
    })?;
    let builder = hidden_utility_builder(&label, WebviewUrl::External(blank_url), data_directory);
    crate::commands::child_webview::add_hidden_child(
        &window,
        builder,
        PhysicalPosition::new(0, 0),
        PhysicalSize::new(1, 1),
    )
    .map_err(|error| {
        SerializableError::new(
            codes::CLEAR_FAILED,
            format!("create isolated clearing webview: {error}"),
        )
    })
}

#[cfg(windows)]
fn clear_browsing_data(
    webview: &tauri::Webview,
    kinds: BrowserDataClearKinds,
) -> Result<(), String> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    webview
        .with_webview(move |platform| {
            let fail_tx = tx.clone();
            if let Err(e) = unsafe { start_clear(&platform, kinds, tx) } {
                let _ = fail_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| format!("with_webview failed: {e}"))?;

    match rx.recv_timeout(CLEAR_TIMEOUT) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(msg)) => Err(format!("ClearBrowsingData failed: {msg}")),
        Err(_) => Err("clear browsing data timed out".to_string()),
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn clear_browsing_data(
    _webview: &tauri::Webview,
    _kinds: BrowserDataClearKinds,
) -> Result<(), String> {
    Err("clearing browser cache/cookies is only supported on Windows (WebView2)".to_string())
}

/// 在 UI 线程发起 `ClearBrowsingData` 后立即返回，结果由完成回调经 `tx` 送回。
///
/// 不用 `wait_for_async_operation`：它在 UI 线程嵌套无超时消息泵，调用方超时后
/// 立即 close 本 WebView 时闭包可能仍在泵里，对象生命周期会被打乱（见 `agent_browser::capture`）。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用：此时 COM 已初始化、
/// `platform` 在闭包期内有效。
#[cfg(windows)]
unsafe fn start_clear(
    platform: &tauri::webview::PlatformWebview,
    kinds: BrowserDataClearKinds,
    tx: std::sync::mpsc::Sender<Result<(), String>>,
) -> windows_core::Result<()> {
    use webview2_com::ClearBrowsingDataCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS,
    };
    use windows_core::Interface;

    let profile2 = platform
        .controller()
        .CoreWebView2()?
        .cast::<ICoreWebView2_13>()?
        .Profile()?
        .cast::<ICoreWebView2Profile2>()?;
    let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
        let _ = tx.send(result.map_err(|e| e.to_string()));
        Ok(())
    }));
    profile2.ClearBrowsingData(
        COREWEBVIEW2_BROWSING_DATA_KINDS(browsing_data_mask(kinds)),
        &handler,
    )
}

/// 把前端勾选项映射为 WebView2 的清除位掩码。
#[cfg(windows)]
fn browsing_data_mask(kinds: BrowserDataClearKinds) -> i32 {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE, COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES,
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
    };

    let mut mask = 0i32;
    if kinds.cache {
        mask |= COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0
            | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0;
    }
    if kinds.cookies {
        mask |= COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES.0;
    }
    mask
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_lock_value() {
        assert_eq!(codes::CLEAR_FAILED, "BROWSER_DATA_CLEAR_FAILED");
    }

    #[cfg(windows)]
    #[test]
    fn mask_covers_only_selected_kinds() {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE as STORAGE,
            COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES as COOKIES,
            COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE as DISK,
        };
        let mask = |cache, cookies| browsing_data_mask(BrowserDataClearKinds { cache, cookies });
        assert_eq!(mask(false, false), 0);
        assert_eq!(mask(true, false), DISK.0 | STORAGE.0);
        assert_eq!(mask(false, true), COOKIES.0);
        assert_eq!(mask(true, true), DISK.0 | STORAGE.0 | COOKIES.0);
    }
}
