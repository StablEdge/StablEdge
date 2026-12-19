//! macOS：用户标签（编辑区 WKWebView）写动作的协议翻译层（mac 分支 §75）。
//!
//! Windows 上 [`super::cdp`] 经 WebView2 的 DevTools 协议执行写动作；WKWebView 没有对应接口，
//! 这里把同一组协议调用翻译成 WebKit 能做的事，[`super::actions`] 不用区分平台：
//! - `Runtime.evaluate` → `callAsyncJavaScript`（页面 world，支持 Promise；WebKit 把应用发起的
//!   脚本视为用户手势），返回值与异常按 CDP 的 `result.value` / `exceptionDetails` 形状给回；
//! - `Input.dispatchMouseEvent` / `Input.insertText` / `Input.dispatchKeyEvent` → 在页面内派发
//!   对应 DOM 事件并补默认动作（`webkit_input.js`）。事件的 `isTrusted` 为 false，跨源 iframe
//!   内部点不进去，这两点与 Windows 不同；
//! - `Page.navigate` → `Webview::navigate`（仍经标签自己的导航规则）。
//!
//! 全程不动原生焦点 / 第一响应者，不抢用户正在输入的窗口。脚本在主线程经 `with_webview`
//! 发起，完成回调经通道送回，由调用方（阻塞线程）超时等待，不在主线程嵌套泵 run loop。

use super::cdp::{cdp_failed, timed_out, CDP_RUNTIME_EVALUATE, CDP_TIMEOUT};
use crate::agent_browser::edge::keys::{CDP_DISPATCH_KEY_EVENT, CDP_INSERT_TEXT};
use crate::agent_browser::AgentBrowserError;
use serde_json::{json, Value};
use std::sync::mpsc;

/// 与 `actions.rs` 里的同名常量一致（那边是私有常量，这里不改共享文件）。
const CDP_DISPATCH_MOUSE: &str = "Input.dispatchMouseEvent";
const CDP_PAGE_NAVIGATE: &str = "Page.navigate";

/// 页面侧输入合成脚本（只声明局部函数，入口 `__stabledgeInput`）。
const INPUT_JS: &str = include_str!("webkit_input.js");

/// 页面里的一次求值结果：`Ok(值)` 或 `Err(页面异常说明)`。
type PageOutcome = Result<Value, String>;

/// 在用户标签上执行一个协议方法（翻译成 WebKit 调用），返回与 CDP 同形状的 JSON。
pub fn call_blocking(
    webview: &tauri::Webview,
    method: &str,
    params: &Value,
) -> Result<Value, AgentBrowserError> {
    match method {
        CDP_RUNTIME_EVALUATE => {
            let body = evaluate_body(str_param(params, "expression")?);
            Ok(match run(webview, body)? {
                Ok(value) => json!({ "result": { "value": value } }),
                Err(text) => json!({ "exceptionDetails": { "text": text } }),
            })
        }
        CDP_DISPATCH_MOUSE | CDP_INSERT_TEXT | CDP_DISPATCH_KEY_EVENT => {
            let op = input_op(method, params)?;
            run(webview, input_body(&op))?.map_err(cdp_failed)
        }
        CDP_PAGE_NAVIGATE => {
            let url = url::Url::parse(str_param(params, "url")?)
                .map_err(|e| cdp_failed(format!("导航地址无效: {e}")))?;
            webview
                .navigate(url)
                .map_err(|e| cdp_failed(format!("导航失败: {e}")))?;
            Ok(json!({}))
        }
        other => Err(cdp_failed(format!(
            "macOS 内置浏览器不支持协议方法 {other}"
        ))),
    }
}

fn str_param<'a>(params: &'a Value, key: &str) -> Result<&'a str, AgentBrowserError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| cdp_failed(format!("缺少参数 {key}")))
}

/// 协议输入参数 → `webkit_input.js` 的操作描述（纯函数）。
fn input_op(method: &str, params: &Value) -> Result<Value, AgentBrowserError> {
    let num = |key: &str| params.get(key).and_then(Value::as_f64);
    match method {
        CDP_DISPATCH_MOUSE => {
            let kind = str_param(params, "type")?;
            let (x, y) = num("x")
                .zip(num("y"))
                .ok_or_else(|| cdp_failed("鼠标事件缺少坐标"))?;
            Ok(json!({ "op": "mouse", "kind": kind, "x": x, "y": y }))
        }
        CDP_INSERT_TEXT => Ok(json!({ "op": "insert", "text": str_param(params, "text")? })),
        CDP_DISPATCH_KEY_EVENT => Ok(json!({
            "op": "key",
            "type": str_param(params, "type")?,
            "key": params.get("key").and_then(Value::as_str).unwrap_or_default(),
            "code": params.get("code").and_then(Value::as_str).unwrap_or_default(),
            "vk": params.get("windowsVirtualKeyCode").and_then(Value::as_u64).unwrap_or(0),
            "modifiers": params.get("modifiers").and_then(Value::as_u64).unwrap_or(0),
            "text": params.get("text").and_then(Value::as_str),
        })),
        other => Err(cdp_failed(format!("不是输入方法 {other}"))),
    }
}

/// 把函数体包进 `{ ok, value | error }` 信封（`callAsyncJavaScript` 的函数体，可 `await`）。
fn envelope(inner: &str) -> String {
    format!(
        r#"try {{
  const __stabledgeValue = await (async () => {{
{inner}
  }})();
  return JSON.stringify({{ ok: true, value: __stabledgeValue === undefined ? null : __stabledgeValue }});
}} catch (e) {{
  return JSON.stringify({{ ok: false, error: String((e && e.message) ? ((e.name ? e.name + ": " : "") + e.message) : e) }});
}}"#
    )
}

/// `Runtime.evaluate` 的表达式 → 函数体（去掉结尾分号，作为一个表达式求值）。
fn evaluate_body(expression: &str) -> String {
    let expr = expression.trim().trim_end_matches(';');
    envelope(&format!("return await ({expr}\n);"))
}

fn input_body(op: &Value) -> String {
    envelope(&format!("{INPUT_JS}\nreturn __stabledgeInput({op});"))
}

/// 解析信封 JSON（纯函数）。
fn parse_envelope(raw: &str) -> Result<PageOutcome, AgentBrowserError> {
    let v: Value =
        serde_json::from_str(raw).map_err(|e| cdp_failed(format!("页面返回无法解析: {e}")))?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(Ok(v.get("value").cloned().unwrap_or(Value::Null)));
    }
    Ok(Err(v
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("JavaScript exception")
        .to_string()))
}

/// 在主线程发起 `callAsyncJavaScript`，在调用线程等待结果。
fn run(webview: &tauri::Webview, body: String) -> Result<PageOutcome, AgentBrowserError> {
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    webview
        .with_webview(move |platform| {
            let fail = tx.clone();
            // SAFETY：闭包由 tauri 在主线程执行，`platform.inner()` 是该标签存活的 WKWebView*。
            if let Err(e) = unsafe { start(&platform, &body, tx) } {
                let _ = fail.send(Err(e));
            }
        })
        .map_err(|e| cdp_failed(format!("with_webview failed: {e}")))?;
    match rx.recv_timeout(CDP_TIMEOUT) {
        Ok(Ok(raw)) => parse_envelope(&raw),
        Ok(Err(msg)) => Err(cdp_failed(msg)),
        Err(mpsc::RecvTimeoutError::Timeout) => Err(timed_out(CDP_TIMEOUT)),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(cdp_failed("内置浏览器标签已关闭或尚未就绪"))
        }
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的主线程闭包内调用。
unsafe fn start(
    platform: &tauri::webview::PlatformWebview,
    body: &str,
    tx: mpsc::Sender<Result<String, String>>,
) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentWorld, WKWebView};

    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let webview = platform
        .inner()
        .cast::<WKWebView>()
        .as_ref()
        .ok_or("WKWebView pointer is null")?;
    let handler = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        // SAFETY：WebKit 保证回调参数在回调期间有效。
        let out = if let Some(error) = unsafe { error.as_ref() } {
            Err(format!(
                "WKWebView callAsyncJavaScript failed: {}",
                error.localizedDescription()
            ))
        } else if let Some(s) = unsafe { value.as_ref() }.and_then(|v| v.downcast_ref::<NSString>())
        {
            Ok(s.to_string())
        } else {
            Err("WKWebView callAsyncJavaScript returned a non-string result".to_string())
        };
        let _ = tx.send(out);
    });
    webview.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
        &NSString::from_str(body),
        None,
        None,
        &WKContentWorld::pageWorld(mtm),
        Some(&handler),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluate_body_awaits_expression_inside_envelope() {
        let body = evaluate_body("(() => 1)();  ");
        assert!(body.contains("return await ((() => 1)()\n);"));
        assert!(body.contains("ok: true"));
        assert!(body.contains("ok: false"));
    }

    #[test]
    fn envelope_parsing() {
        assert_eq!(
            parse_envelope(r#"{"ok":true,"value":{"found":true}}"#).unwrap(),
            Ok(json!({ "found": true }))
        );
        assert_eq!(
            parse_envelope(r#"{"ok":false,"error":"TypeError: x"}"#).unwrap(),
            Err("TypeError: x".to_string())
        );
        assert!(parse_envelope("not json").is_err());
    }

    #[test]
    fn mouse_and_text_ops_carry_params() {
        let op = input_op(
            CDP_DISPATCH_MOUSE,
            &json!({ "type": "mousePressed", "x": 10.5, "y": 20.0, "button": "left" }),
        )
        .unwrap();
        assert_eq!(
            op,
            json!({ "op": "mouse", "kind": "mousePressed", "x": 10.5, "y": 20.0 })
        );
        let op = input_op(CDP_INSERT_TEXT, &json!({ "text": "你好\"x" })).unwrap();
        assert!(input_body(&op).contains(r#"__stabledgeInput({"op":"insert","text":"你好\"x"})"#));
        assert!(input_op(CDP_DISPATCH_MOUSE, &json!({ "type": "mouseMoved" })).is_err());
    }

    #[test]
    fn key_commands_translate_to_key_ops() {
        use crate::agent_browser::edge::keys::key_commands;
        let cmds = key_commands("Enter").unwrap();
        let down = input_op(cmds[0].method, &cmds[0].params).unwrap();
        assert_eq!(down["op"], "key");
        assert_eq!(down["key"], "Enter");
        assert_eq!(down["vk"], 13);
        assert_eq!(down["text"], "\r");
        let up = input_op(cmds[1].method, &cmds[1].params).unwrap();
        assert_eq!(up["type"], "keyUp");
        // 非 ASCII 字符走 insertText。
        let cmds = key_commands("中").unwrap();
        assert_eq!(
            input_op(cmds[0].method, &cmds[0].params).unwrap()["op"],
            "insert"
        );
    }
}
