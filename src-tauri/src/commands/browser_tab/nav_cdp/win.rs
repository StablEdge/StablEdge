//! WebView2 侧接线：订阅 [`EVENTS`]、取主框架 id、开 `Network` 域。

use super::track::DocTracker;
use super::{emit, EVENTS, TARGET};
use std::sync::{Arc, Mutex};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2DevToolsProtocolEventReceivedEventArgs,
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler,
};
use windows_core::{PCWSTR, PWSTR};

type EventArgs = ICoreWebView2DevToolsProtocolEventReceivedEventArgs;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn log_call_failure(method: &str, error: &windows_core::Error) {
    tracing::debug!(target: TARGET, method, error = %error, "devtools call for document diagnostics failed");
}

/// 调一个 CDP 方法，结果 JSON 交给 `done`（失败只记 debug）。
///
/// # Safety
/// 仅可在 UI 线程（`with_webview` 闭包或 WebView2 回调）内调用。
unsafe fn call(
    core: &ICoreWebView2,
    method: &'static str,
    params: &str,
    done: impl FnOnce(&str) + 'static,
) -> windows_core::Result<()> {
    let (method_w, params_w) = (wide(method), wide(params));
    let on_done = move |result: windows_core::Result<()>, json: String| {
        match result {
            Ok(()) => done(&json),
            Err(e) => log_call_failure(method, &e),
        }
        Ok(())
    };
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(on_done));
    // SAFETY: 调用方保证在 UI 线程；宽字符缓冲在调用返回前一直存活（WebView2 同步拷贝）。
    unsafe {
        core.CallDevToolsProtocolMethod(
            PCWSTR(method_w.as_ptr()),
            PCWSTR(params_w.as_ptr()),
            &handler,
        )
    }
}

/// 一条 CDP 事件：取参数 JSON → 跟踪器解析 → 记日志。
///
/// # Safety
/// 仅可在 WebView2 的 `DevToolsProtocolEventReceived` 回调内调用（UI 线程，`args` 有效）。
unsafe fn on_event(
    tab_id: &str,
    docs: &Mutex<DocTracker>,
    event: &str,
    args: &EventArgs,
) -> windows_core::Result<()> {
    let mut raw = PWSTR::null();
    // SAFETY: 见函数文档；take_pwstr 负责释放字符串。
    unsafe { args.ParameterObjectAsJson(&mut raw) }?;
    let json = take_pwstr(raw);
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) else {
        return Ok(());
    };
    let line = docs.lock().ok().and_then(|mut d| d.handle(event, &value));
    if let Some(line) = line {
        emit(tab_id, &line);
    }
    Ok(())
}

/// 订阅文档相关的 `Network` 事件并开 `Network` 域。
///
/// 注册 token 不保存：与 WebView2 官方示例一致，receiver 释放后订阅仍在；处理器生命周期与
/// 子 WebView 一致，销毁时随 COM 引用一并释放。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用，`platform` 在闭包期内有效。
pub(super) unsafe fn subscribe(
    platform: &tauri::webview::PlatformWebview,
    tab_id: String,
) -> windows_core::Result<()> {
    // SAFETY: 见函数文档。
    let core = unsafe { platform.controller().CoreWebView2() }?;
    let tracker = Arc::new(Mutex::new(DocTracker::default()));
    for event in EVENTS {
        let name = wide(event);
        // SAFETY: UI 线程；事件名缓冲在调用返回前一直存活。
        let receiver = unsafe { core.GetDevToolsProtocolEventReceiver(PCWSTR(name.as_ptr())) }?;
        let (tab, docs) = (tab_id.clone(), tracker.clone());
        let on_received = move |_: Option<ICoreWebView2>, args: Option<EventArgs>| match args {
            // SAFETY: 回调由 WebView2 在 UI 线程派发，args 在回调期内有效。
            Some(args) => unsafe { on_event(&tab, &docs, event, &args) },
            None => Ok(()),
        };
        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(on_received));
        let mut token = 0i64;
        // SAFETY: UI 线程；handler 由 WebView2 持有引用。
        unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) }?;
    }
    let frames = tracker.clone();
    let on_frames = move |json: &str| {
        let value = serde_json::from_str::<serde_json::Value>(json).unwrap_or_default();
        let id = value.pointer("/frameTree/frame/id");
        if let (Some(id), Ok(mut docs)) = (id.and_then(|v| v.as_str()), frames.lock()) {
            docs.set_main_frame(id);
        }
    };
    // SAFETY: 同上，仍在 UI 线程闭包内。
    unsafe {
        call(&core, "Page.getFrameTree", "{}", on_frames)?;
        // 只要事件，不留响应体：缓冲上限设 0，免得每个标签按默认上限缓存几十 MB。
        let no_buffer = r#"{"maxTotalBufferSize":0,"maxResourceBufferSize":0,"maxPostDataSize":0}"#;
        call(&core, "Network.enable", no_buffer, |_| {})?;
    }
    tracing::info!(target: TARGET, tab_id = tab_id.as_str(), "document network diagnostics installed");
    Ok(())
}
