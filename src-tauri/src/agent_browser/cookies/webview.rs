//! Windows：在来源 WebView（见 [`super::source`]）上读写 Cookie。
//!
//! - 读：优先 `CallDevToolsProtocolMethod("Network.getAllCookies")` 取整个 Profile，再由
//!   调用方按站点过滤；DevTools 调用失败（策略禁用等）时退回 `CookieManager::GetCookies`，
//!   对目标 URL 与站点根各取一次——它只返回会发给该 URL 的 Cookie，覆盖不到兄弟子域。
//! - 写：`CreateCookie` + `AddOrUpdateCookie`，逐条容错；分区 Cookie 这个接口写不了，跳过计数。
//!
//! 来源是 [`CookieSource::Profile`] 时临时建一个 1×1 的隐藏子 WebView 绑定该目录，用完关闭
//! （模板同 `commands::browser_data_clear`）；它与标签一样经
//! [`crate::commands::browser_webview_env::hidden_utility_builder`] 绑定目录，WebView2 环境参数一致，
//! 可以和同 Profile 的标签共用浏览器进程。
//!
//! 所有操作都在 UI 线程只负责发起，结果经完成回调送回，调用线程超时等待；不在 UI 线程嵌套
//! 消息泵（原因见 [`crate::agent_browser::capture`]）。Cookie 只在本进程内存中流转。

use super::source::CookieSource;
use super::{cdp, CookieRecord};
use crate::agent_browser::AgentBrowserError;
use std::sync::mpsc;
use std::time::Duration;

const COOKIE_TIMEOUT: Duration = Duration::from_secs(15);
const HIDDEN_LABEL_PREFIX: &str = crate::ipc::constants::windows::BROWSER_COOKIE_PREFIX;
const BLANK_URL: &str = "about:blank";
const GET_ALL_COOKIES: &str = "Network.getAllCookies";
const EMPTY_PARAMS: &str = "{}";

type CookieSender<T> = mpsc::Sender<Result<T, String>>;

/// 写入结果：成功条数与失败（含跳过）条数。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WriteOutcome {
    pub written: usize,
    pub failed: usize,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 读取来源 Profile 的 Cookie；`fallback_urls` 只在 DevTools 读取失败时使用。
pub fn read_all(
    source: &CookieSource,
    fallback_urls: &[String],
) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let urls = fallback_urls.to_vec();
    with_target(source, move |webview| {
        match run(webview, |platform, tx| unsafe {
            start_get_all(&platform, tx)
        }) {
            Ok(records) => Ok(records),
            Err(e) => {
                tracing::debug!(target: "stabledge::agent_browser", error = %e, "Network.getAllCookies unavailable; falling back to GetCookies");
                let mut out: Vec<CookieRecord> = Vec::new();
                for url in urls {
                    let got = run(webview, move |platform, tx| unsafe {
                        start_read(&platform, &url, tx)
                    })?;
                    for c in got {
                        if !out.iter().any(|o| same_cookie(o, &c)) {
                            out.push(c);
                        }
                    }
                }
                Ok(out)
            }
        }
    })
}

/// 把 Cookie 写进来源 Profile。
pub fn write(
    source: &CookieSource,
    records: Vec<CookieRecord>,
) -> Result<WriteOutcome, AgentBrowserError> {
    with_target(source, move |webview| {
        run(webview, move |platform, tx| {
            let outcome = unsafe { write_inner(&platform, &records) };
            let _ = tx.send(outcome.map_err(|e| e.to_string()));
            Ok(())
        })
    })
}

fn same_cookie(a: &CookieRecord, b: &CookieRecord) -> bool {
    a.name == b.name && a.domain == b.domain && a.path == b.path
}

fn with_target<T>(
    source: &CookieSource,
    f: impl FnOnce(&tauri::Webview) -> Result<T, AgentBrowserError>,
) -> Result<T, AgentBrowserError> {
    use tauri::Manager;
    let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
    match source {
        CookieSource::Tab { label, .. } => {
            let webview = app.get_webview(label).ok_or_else(|| {
                AgentBrowserError::WebviewNotReady("browser tab webview is gone".into())
            })?;
            f(&webview)
        }
        CookieSource::Profile { data_dir } => {
            let webview = create_hidden(&app, data_dir)?;
            let result = f(&webview);
            let _ = webview.close();
            result
        }
        CookieSource::Unavailable { code, .. } => {
            Err(AgentBrowserError::WebviewNotReady((*code).to_string()))
        }
    }
}

fn create_hidden(
    app: &tauri::AppHandle,
    data_dir: &std::path::Path,
) -> Result<tauri::Webview, AgentBrowserError> {
    use crate::commands::browser_webview_env::hidden_utility_builder;
    use crate::ipc::constants::windows as win_labels;
    use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewUrl};

    let window = app
        .get_window(win_labels::MAIN)
        .ok_or_else(|| AgentBrowserError::WebviewNotReady("main window missing".into()))?;
    let generation = app
        .state::<crate::state::AppState>()
        .issue_account_scope_token()
        .map(|token| token.generation)
        .unwrap_or(0);
    let label = format!("{HIDDEN_LABEL_PREFIX}{generation}-{}", uuid::Uuid::new_v4());
    let blank = BLANK_URL
        .parse()
        .map_err(|e| AgentBrowserError::Internal(format!("parse blank URL: {e}")))?;
    let builder =
        hidden_utility_builder(&label, WebviewUrl::External(blank), data_dir.to_path_buf());
    let webview = window
        .add_child(
            builder,
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(1, 1),
        )
        .map_err(|e| AgentBrowserError::Internal(format!("create cookie webview: {e}")))?;
    let _ = webview.hide();
    Ok(webview)
}

/// 在 `webview` 的 UI 线程上运行 `start`，调用线程超时等待它经 `tx` 送回的结果。
fn run<T: Send + 'static>(
    webview: &tauri::Webview,
    start: impl FnOnce(tauri::webview::PlatformWebview, CookieSender<T>) -> webview2_com::Result<()>
        + Send
        + 'static,
) -> Result<T, AgentBrowserError> {
    let (tx, rx) = mpsc::channel::<Result<T, String>>();
    webview
        .with_webview(move |platform| {
            let fail_tx = tx.clone();
            if let Err(e) = start(platform, tx) {
                let _ = fail_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))?;
    match rx.recv_timeout(COOKIE_TIMEOUT) {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WebView2 cookie operation failed: {msg}"
        ))),
        Err(_) => Err(AgentBrowserError::Timeout(COOKIE_TIMEOUT.as_secs())),
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用。
unsafe fn start_get_all(
    platform: &tauri::webview::PlatformWebview,
    tx: CookieSender<Vec<CookieRecord>>,
) -> webview2_com::Result<()> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::PCWSTR;

    let core = platform.controller().CoreWebView2()?;
    let method = wide(GET_ALL_COOKIES);
    let params = wide(EMPTY_PARAMS);
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            // serde_json 的错误只带行列号，不会把 Cookie 值带进错误文本。
            let outcome = result
                .map_err(|e| e.to_string())
                .and_then(|()| {
                    serde_json::from_str::<serde_json::Value>(&json)
                        .map_err(|e| format!("decode devtools result: {e}"))
                })
                .map(|v| cdp::from_cdp_cookies(&v));
            let _ = tx.send(outcome);
            Ok(())
        }));
    // 方法名与参数同步拷贝，宽字符缓冲只需活到调用返回。
    core.CallDevToolsProtocolMethod(PCWSTR(method.as_ptr()), PCWSTR(params.as_ptr()), &handler)?;
    Ok(())
}

unsafe fn cookie_manager(
    platform: &tauri::webview::PlatformWebview,
) -> webview2_com::Result<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CookieManager>
{
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
    use windows_core::Interface;
    let core = platform.controller().CoreWebView2()?;
    Ok(core.cast::<ICoreWebView2_2>()?.CookieManager()?)
}

/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用。
unsafe fn start_read(
    platform: &tauri::webview::PlatformWebview,
    url: &str,
    tx: CookieSender<Vec<CookieRecord>>,
) -> webview2_com::Result<()> {
    use webview2_com::GetCookiesCompletedHandler;
    use windows_core::PCWSTR;

    let manager = cookie_manager(platform)?;
    let uri = wide(url);
    let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
        let outcome = result
            .and_then(|()| match list {
                Some(list) => super::webview_codec::collect_cookies(&list),
                None => Ok(Vec::new()),
            })
            .map_err(|e| e.to_string());
        let _ = tx.send(outcome);
        Ok(())
    }));
    manager.GetCookies(PCWSTR(uri.as_ptr()), &handler)?;
    Ok(())
}

/// 逐条写入，单条失败只计数。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用。
unsafe fn write_inner(
    platform: &tauri::webview::PlatformWebview,
    records: &[CookieRecord],
) -> webview2_com::Result<WriteOutcome> {
    let manager = cookie_manager(platform)?;
    let mut outcome = WriteOutcome::default();
    for record in records {
        if record.partition_key.is_some() {
            outcome.failed += 1;
            continue;
        }
        match super::webview_codec::write_one(&manager, record) {
            Ok(()) => outcome.written += 1,
            Err(_) => outcome.failed += 1,
        }
    }
    Ok(outcome)
}
