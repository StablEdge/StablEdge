//! 用户标签（编辑区内嵌 WebView2）上的 DevTools 协议调用。
//!
//! 走 `ICoreWebView2::CallDevToolsProtocolMethod`：在 UI 线程发起、完成回调送回 JSON，
//! 等待挪到阻塞线程池（[`capture::run_blocking`]），超时 [`CDP_TIMEOUT`]。
//! 不开 IPC / WebMessage；`Input.dispatch*` 在渲染器内合成，不经 OS 输入队列，因此不会被
//! 接手钩子（`input_watch`）当成用户输入。
//!
//! macOS（mac 分支 §75）：同一组协议调用由 [`super::webkit`] 翻译成 WKWebView 调用；
//! 其它平台返回 `Unsupported`。

use super::codes::{coded, BROWSER_USER_ACTION_TIMEOUT, BROWSER_USER_CDP_FAILED};
use crate::agent_browser::{capture, AgentBrowserError};
use serde_json::{json, Value};
use std::time::Duration;

/// 单次协议调用的等待上限（含页面 JS 执行与 `awaitPromise`）。
pub const CDP_TIMEOUT: Duration = Duration::from_secs(15);

/// 页面求值的协议方法。
pub const CDP_RUNTIME_EVALUATE: &str = "Runtime.evaluate";

/// 在用户标签上调用一个协议方法，返回结果 JSON。
pub async fn call(
    webview: tauri::Webview,
    method: &'static str,
    params: Value,
) -> Result<Value, AgentBrowserError> {
    capture::run_blocking("user tab cdp", move || {
        call_blocking(&webview, method, &params)
    })
    .await
}

/// 求值表达式（`returnByValue` + `awaitPromise` + `userGesture`），返回 `result.value`；
/// 页面抛错映射为 [`BROWSER_USER_CDP_FAILED`]，消息带异常描述。
pub async fn evaluate(
    webview: tauri::Webview,
    expression: &str,
) -> Result<Value, AgentBrowserError> {
    let result = call(webview, CDP_RUNTIME_EVALUATE, evaluate_params(expression)).await?;
    evaluate_result(&result)
}

/// `Runtime.evaluate` 参数。
pub fn evaluate_params(expression: &str) -> Value {
    json!({
        "expression": expression,
        "returnByValue": true,
        "awaitPromise": true,
        "userGesture": true,
    })
}

/// 解析 `Runtime.evaluate` 的返回：有 `exceptionDetails` 即失败。
pub fn evaluate_result(result: &Value) -> Result<Value, AgentBrowserError> {
    if let Some(exc) = result.get("exceptionDetails") {
        let text = exc
            .get("exception")
            .and_then(|e| e.get("description"))
            .and_then(Value::as_str)
            .or_else(|| exc.get("text").and_then(Value::as_str))
            .unwrap_or("JavaScript exception");
        return Err(cdp_failed(text));
    }
    Ok(result
        .get("result")
        .and_then(|r| r.get("value"))
        .cloned()
        .unwrap_or(Value::Null))
}

/// 协议失败错误（统一错误码）。
pub fn cdp_failed(detail: impl std::fmt::Display) -> AgentBrowserError {
    AgentBrowserError::Internal(coded(BROWSER_USER_CDP_FAILED, detail))
}

/// 超时错误（统一错误码，秒数写进消息）。
pub fn timed_out(limit: Duration) -> AgentBrowserError {
    AgentBrowserError::Internal(coded(
        BROWSER_USER_ACTION_TIMEOUT,
        format!("页面操作 {}s 内没有完成", limit.as_secs()),
    ))
}

#[cfg(target_os = "macos")]
fn call_blocking(
    webview: &tauri::Webview,
    method: &'static str,
    params: &Value,
) -> Result<Value, AgentBrowserError> {
    super::webkit::call_blocking(webview, method, params)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn call_blocking(
    webview: &tauri::Webview,
    method: &'static str,
    params: &Value,
) -> Result<Value, AgentBrowserError> {
    let _ = (webview, method, params);
    Err(AgentBrowserError::Unsupported(
        "操作用户标签当前仅支持 Windows（WebView2 DevTools 协议）".to_string(),
    ))
}

#[cfg(windows)]
type CdpOutcome = Result<String, String>;

#[cfg(windows)]
fn call_blocking(
    webview: &tauri::Webview,
    method: &'static str,
    params: &Value,
) -> Result<Value, AgentBrowserError> {
    let (tx, rx) = std::sync::mpsc::channel::<CdpOutcome>();
    let params = params.to_string();
    webview
        .with_webview(move |platform| {
            let fail_tx = tx.clone();
            if let Err(e) = start_call(&platform, method, &params, tx) {
                let _ = fail_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| cdp_failed(format!("with_webview failed: {e}")))?;
    let raw = wait_call(&rx, CDP_TIMEOUT)?;
    serde_json::from_str(&raw).map_err(|e| cdp_failed(format!("{method} 返回无法解析: {e}")))
}

/// 等待完成回调；超时返回带码的超时错误。
#[cfg(windows)]
fn wait_call(
    rx: &std::sync::mpsc::Receiver<CdpOutcome>,
    limit: Duration,
) -> Result<String, AgentBrowserError> {
    match rx.recv_timeout(limit) {
        Ok(Ok(json)) => Ok(json),
        Ok(Err(msg)) => Err(cdp_failed(msg)),
        Err(_) => Err(timed_out(limit)),
    }
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 发起协议调用后立即返回，结果经 `tx` 送回（不在 UI 线程嵌套消息泵，理由同 `capture`）。
///
/// 只在 `with_webview` 派发的 UI 线程闭包内调用：COM 已初始化、`platform` 在闭包期内有效。
#[cfg(windows)]
fn start_call(
    platform: &tauri::webview::PlatformWebview,
    method: &str,
    params: &str,
    tx: std::sync::mpsc::Sender<CdpOutcome>,
) -> windows_core::Result<()> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::PCWSTR;

    // SAFETY: UI 线程、controller 有效（见函数文档）。
    let core = unsafe { platform.controller().CoreWebView2() }?;
    let method = wide(method);
    let params = wide(params);
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            let _ = tx.send(result.map(|()| json).map_err(|e| e.to_string()));
            Ok(())
        }));
    // SAFETY: UI 线程；宽字符缓冲在调用返回前一直存活（WebView2 同步拷贝）。
    unsafe {
        core.CallDevToolsProtocolMethod(PCWSTR(method.as_ptr()), PCWSTR(params.as_ptr()), &handler)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluate_params_await_and_gesture() {
        let p = evaluate_params("1+1");
        assert_eq!(p["expression"], "1+1");
        assert_eq!(p["returnByValue"], true);
        assert_eq!(p["awaitPromise"], true);
        assert_eq!(p["userGesture"], true);
    }

    #[test]
    fn evaluate_result_maps_exception_to_coded_error() {
        let ok = evaluate_result(&json!({"result": {"type": "number", "value": 2}})).unwrap();
        assert_eq!(ok, json!(2));
        let none = evaluate_result(&json!({"result": {"type": "undefined"}})).unwrap();
        assert_eq!(none, Value::Null);
        let err = evaluate_result(&json!({
            "result": {},
            "exceptionDetails": {"text": "Uncaught", "exception": {"description": "Error: boom"}}
        }))
        .unwrap_err();
        assert!(
            matches!(err, AgentBrowserError::Internal(m) if m == "BROWSER_USER_CDP_FAILED: Error: boom")
        );
    }

    #[test]
    fn timeout_message_has_code_and_seconds() {
        let err = timed_out(CDP_TIMEOUT);
        assert!(
            matches!(err, AgentBrowserError::Internal(m) if m.starts_with("BROWSER_USER_ACTION_TIMEOUT: ") && m.contains("15s"))
        );
    }

    #[cfg(windows)]
    #[test]
    fn wait_call_maps_outcomes() {
        const SHORT_WAIT: Duration = Duration::from_millis(50);
        let (tx, rx) = std::sync::mpsc::channel::<CdpOutcome>();
        tx.send(Ok("{}".to_string())).unwrap();
        assert_eq!(wait_call(&rx, SHORT_WAIT).unwrap(), "{}");
        tx.send(Err("0x80004005".to_string())).unwrap();
        assert!(
            matches!(wait_call(&rx, SHORT_WAIT), Err(AgentBrowserError::Internal(m)) if m.starts_with("BROWSER_USER_CDP_FAILED: "))
        );
        assert!(
            matches!(wait_call(&rx, SHORT_WAIT), Err(AgentBrowserError::Internal(m)) if m.starts_with("BROWSER_USER_ACTION_TIMEOUT: "))
        );
        drop(tx);
    }
}
