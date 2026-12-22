//! 内嵌 WebView2 专用的 DOM 脚本与**原生带返回值求值**（只进图形版；从 `dom.rs` 拆出）。
//!
//! get_text / execute_js 在 WebView2 上用 `ICoreWebView2::ExecuteScript`：脚本返回一个
//! `{ ok, value | error }` 信封对象，WebView2 把它序列化成 JSON 经完成回调回传，不触发
//! 任何页面导航。信封的生成与解析是后端无关的，留在 [`super::dom`]。
//!
//! 平台边界：带返回值求值在 Windows WebView2 与 macOS WKWebView（mac 分支）落地；其它平台返回明确
//! 「不支持」错误，不静默吞掉。

use super::dom::js_string;
use super::{AgentBrowserError, DOM_RESULT_MAX_CHARS};

/// 原生求值完成的等待上限。
#[cfg(any(windows, target_os = "macos"))]
const EVAL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// 生成「向输入框写入文本并派发 input/change」的脚本（fire-and-forget）。
pub fn type_script(selector: &str, text: &str) -> String {
    let sel = js_string(selector);
    let val = js_string(text);
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) throw new Error("Element not found: " + {sel});
  el.focus();
  el.value = {val};
  el.dispatchEvent(new Event("input", {{ bubbles: true }}));
  el.dispatchEvent(new Event("change", {{ bubbles: true }}));
}})();"#
    )
}

/// 生成「页面只读快照」信封脚本：`value` 为 JSON 字符串 `{ url, title, text }`，
/// `text` 取 `selector`（缺省 `body`）的可见文本并截断到 [`DOM_RESULT_MAX_CHARS`]。
/// 用于 `target="user"` 读取用户正在看的标签；脚本不修改页面。
pub fn page_snapshot_script(selector: Option<&str>) -> String {
    let sel = js_string(
        selector
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("body"),
    );
    format!(
        r#"(() => {{
  try {{
    const el = document.querySelector({sel});
    const text = el ? (el.innerText || el.textContent || "") : "";
    return {{ ok: true, value: JSON.stringify({{
      url: String(location.href || ""),
      title: String(document.title || ""),
      text: String(text).slice(0, {max})
    }}) }};
  }} catch (e) {{
    return {{ ok: false, error: (e && e.message) ? e.message : String(e) }};
  }}
}})()"#,
        max = DOM_RESULT_MAX_CHARS
    )
}

/// async 上下文用的 [`evaluate`]：`ExecuteScript` 仍在 UI 线程发起与回调，只把
/// 最长 `EVAL_TIMEOUT` 的等待挪到阻塞线程池；超时仍返回原 `Timeout`。
pub async fn evaluate_async(
    webview: tauri::Webview,
    script: String,
) -> Result<String, AgentBrowserError> {
    super::capture::run_blocking("webview evaluate", move || evaluate(&webview, script)).await
}

/// 在目标 WebView 上同步求值脚本，返回 `ExecuteScript` 的原始 JSON 结果字符串
/// （WebView2 后端专用；CDP 后端有自己的求值路径）。会阻塞调用线程，async 上下文改用
/// [`evaluate_async`]。
pub fn evaluate(webview: &tauri::Webview, script: String) -> Result<String, AgentBrowserError> {
    #[cfg(windows)]
    {
        evaluate_windows(webview, script)
    }
    // mac 分支专属：WKWebView evaluateJavaScript（保护清单 agent 浏览器节；0.4.6 合并从 dom.rs 移来）。
    #[cfg(target_os = "macos")]
    {
        evaluate_macos(webview, script)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (webview, script);
        Err(AgentBrowserError::Unsupported(
            "内置浏览器原生 JS 求值当前仅支持 Windows（WebView2 ExecuteScript）与 macOS（WKWebView evaluateJavaScript）".to_string(),
        ))
    }
}

#[cfg(target_os = "macos")]
fn evaluate_macos(webview: &tauri::Webview, script: String) -> Result<String, AgentBrowserError> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    webview
        .with_webview(move |platform| {
            let result = unsafe { evaluate_macos_inner(&platform, &script) };
            let _ = tx.send(result);
        })
        .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))?;

    match rx.recv_timeout(EVAL_TIMEOUT) {
        Ok(Ok(json)) => Ok(json),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WKWebView evaluateJavaScript failed: {msg}"
        ))),
        Err(_) => Err(AgentBrowserError::Timeout(EVAL_TIMEOUT.as_secs())),
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的主线程闭包内调用：`platform.inner()` 必须是当前
/// WebView 对应的有效 `WKWebView*`，且本函数会泵当前主线程 run loop 驱动异步
/// completion block 返回。
#[cfg(target_os = "macos")]
unsafe fn evaluate_macos_inner(
    platform: &tauri::webview::PlatformWebview,
    script: &str,
) -> Result<String, String> {
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSError, NSRunLoop, NSString};
    use objc2_web_kit::WKWebView;
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    let raw = platform.inner().cast::<WKWebView>();
    let webview = raw
        .as_ref()
        .ok_or_else(|| "WKWebView pointer is null".to_string())?;
    let js = NSString::from_str(&super::dom::wrap_for_macos(script));
    let result_slot: Rc<RefCell<Option<Result<String, String>>>> = Rc::new(RefCell::new(None));
    let result_capture = result_slot.clone();

    let handler = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        let next = if let Some(error) = unsafe { error.as_ref() } {
            Err(error.localizedDescription().to_string())
        } else if let Some(value) = unsafe { value.as_ref() } {
            value
                .downcast_ref::<NSString>()
                .map(|s| s.to_string())
                .ok_or_else(|| {
                    "WKWebView evaluateJavaScript returned a non-string result".to_string()
                })
        } else {
            Err("WKWebView evaluateJavaScript returned nil".to_string())
        };
        *result_capture.borrow_mut() = Some(next);
    });

    webview.evaluateJavaScript_completionHandler(&js, Some(&handler));

    let run_loop = NSRunLoop::currentRunLoop();
    let deadline = Instant::now() + EVAL_TIMEOUT;
    while result_slot.borrow().is_none() {
        if Instant::now() >= deadline {
            return Err(format!(
                "WKWebView evaluateJavaScript timed out after {}s",
                EVAL_TIMEOUT.as_secs()
            ));
        }
        let until = NSDate::dateWithTimeIntervalSinceNow(0.01);
        run_loop.runMode_beforeDate(NSDefaultRunLoopMode, &until);
        std::thread::sleep(Duration::from_millis(1));
    }

    let result = result_slot
        .borrow_mut()
        .take()
        .expect("result slot was checked above");
    result
}

#[cfg(windows)]
fn evaluate_windows(webview: &tauri::Webview, script: String) -> Result<String, AgentBrowserError> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    webview
        .with_webview(move |platform| {
            let fail_tx = tx.clone();
            if let Err(e) = unsafe { start_evaluate(&platform, &script, tx) } {
                let _ = fail_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))?;

    wait_evaluate(&rx, EVAL_TIMEOUT)
}

/// 等待求值回调并映射结果；超时返回 `Timeout(limit 秒)`。
#[cfg(windows)]
fn wait_evaluate(
    rx: &std::sync::mpsc::Receiver<Result<String, String>>,
    limit: std::time::Duration,
) -> Result<String, AgentBrowserError> {
    match rx.recv_timeout(limit) {
        Ok(Ok(json)) => Ok(json),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WebView2 ExecuteScript failed: {msg}"
        ))),
        Err(_) => Err(AgentBrowserError::Timeout(limit.as_secs())),
    }
}

/// 在 UI 线程发起 `ExecuteScript` 后立即返回，结果由完成回调经 `tx` 送回。
///
/// 不用 `wait_for_async_operation`，原因见 [`super::capture`]：它在 UI 线程嵌套无超时
/// 消息泵，调用方超时放弃后嵌套泵仍不退出，tauri / WebView2 回调会在其中重入。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用：COM 已初始化、`platform` 在
/// 闭包期内有效。
#[cfg(windows)]
unsafe fn start_evaluate(
    platform: &tauri::webview::PlatformWebview,
    script: &str,
    tx: std::sync::mpsc::Sender<Result<String, String>>,
) -> windows_core::Result<()> {
    use webview2_com::ExecuteScriptCompletedHandler;

    let core = platform.controller().CoreWebView2()?;
    let wide: Vec<u16> = script.encode_utf16().chain(std::iter::once(0)).collect();
    let handler = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
        let _ = tx.send(result.map(|()| json).map_err(|e| e.to_string()));
        Ok(())
    }));
    // ExecuteScript 同步拷贝脚本文本，`wide` 只需活到调用返回。
    core.ExecuteScript(windows_core::PCWSTR(wide.as_ptr()), &handler)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn type_script_escapes_value() {
        let s = type_script("#q", "he\"llo");
        assert!(s.contains(r#"el.value = "he\"llo""#));
    }

    #[test]
    fn page_snapshot_script_defaults_to_body_and_is_read_only() {
        let s = page_snapshot_script(None);
        assert!(s.contains(r#"document.querySelector("body")"#));
        assert!(s.contains("location.href"));
        assert!(s.contains("document.title"));
        assert!(!s.contains(".click()"));
        assert!(!s.contains(".value ="));
        let custom = page_snapshot_script(Some("  #main  "));
        assert!(custom.contains(r##"document.querySelector("#main")"##));
        assert!(page_snapshot_script(Some("   ")).contains(r#"querySelector("body")"#));
    }

    #[cfg(windows)]
    #[tokio::test(flavor = "current_thread")]
    async fn wait_evaluate_times_out_off_worker() {
        const SHORT_WAIT: std::time::Duration = std::time::Duration::from_millis(50);
        let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
        let (progress_tx, progress_rx) = tokio::sync::oneshot::channel::<()>();
        let ticker = tokio::spawn(async move {
            let _ = progress_tx.send(());
        });
        let result = crate::agent_browser::capture::run_blocking("test evaluate", move || {
            wait_evaluate(&rx, SHORT_WAIT)
        })
        .await;
        drop(tx);
        assert!(matches!(result, Err(AgentBrowserError::Timeout(s)) if s == SHORT_WAIT.as_secs()));
        ticker.await.unwrap();
        assert!(progress_rx.await.is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn wait_evaluate_maps_callback_outcomes() {
        const SHORT_WAIT: std::time::Duration = std::time::Duration::from_millis(50);
        let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
        tx.send(Ok("{}".to_string())).unwrap();
        assert_eq!(wait_evaluate(&rx, SHORT_WAIT).unwrap(), "{}");
        tx.send(Err("hr".to_string())).unwrap();
        assert!(
            matches!(wait_evaluate(&rx, SHORT_WAIT), Err(AgentBrowserError::Internal(m)) if m.contains("hr"))
        );
    }
}
