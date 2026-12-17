//! agent 浏览器 DOM 自动化的**后端无关**脚本生成与信封解析（两种构建都编）。
//!
//! 取代旧的「`window.location.href = stabledge-agent-result://...` 导航劫持回传」
//! 方案（把结果通道漏进 UI 的 `on_navigation`、且会触发页面导航）。get_text /
//! execute_js 的脚本返回一个 `{ ok, value | error }` 信封对象，WebView2
//! `ExecuteScript` 与 CDP `Runtime.evaluate(returnByValue)` 都把它序列化成 JSON 回传，
//! 再由 [`parse_envelope`] 解出。
//!
//! WebView2 专用的部分（type 脚本、用户标签快照脚本、`ExecuteScript` 原生求值）在
//! `dom_webview.rs`，只进图形版；Linux（WebKitGTK）的带返回值求值在 `webkit_gtk/`，同样只进图形版。

use super::{AgentBrowserError, DOM_RESULT_MAX_CHARS};

/// 把字符串编码为可安全嵌入 JS 源码的字面量（含引号），无注入面。
pub(super) fn js_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// 生成「点击选择器元素」的脚本（fire-and-forget，缺失元素抛错）。
pub fn click_script(selector: &str) -> String {
    let sel = js_string(selector);
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) throw new Error("Element not found: " + {sel});
  el.click();
}})();"#
    )
}

/// 生成「读取选择器元素可见文本」的信封脚本（返回 `{ ok, value | error }`）。
pub fn get_text_script(selector: &str) -> String {
    let sel = js_string(selector);
    format!(
        r#"(() => {{
  try {{
    const el = document.querySelector({sel});
    const text = el ? (el.innerText || el.textContent || "") : "";
    return {{ ok: true, value: String(text).slice(0, {max}) }};
  }} catch (e) {{
    return {{ ok: false, error: (e && e.message) ? e.message : String(e) }};
  }}
}})()"#,
        max = DOM_RESULT_MAX_CHARS
    )
}

/// 生成「执行用户 JS 并回传其结果」的信封脚本（返回 `{ ok, value | error }`）。
///
/// 同步表达式直接序列化结果；返回 Promise 等异步值无法被 `ExecuteScript` 等待，
/// 会序列化为 `[object Promise]`（已在设计文档登记的已知限制）。
pub fn execute_js_script(script: &str) -> String {
    let body = js_string(script);
    format!(
        r#"(() => {{
  try {{
    const __r = (function () {{ return eval({body}); }})();
    return {{ ok: true, value: __r === undefined ? "undefined" : String(__r).slice(0, {max}) }};
  }} catch (e) {{
    return {{ ok: false, error: (e && e.message) ? e.message : String(e) }};
  }}
}})()"#,
        max = DOM_RESULT_MAX_CHARS
    )
}

/// 解析 `{ ok, value | error }` 信封 JSON：`ok=true` 取 `value`，否则把 `error`
/// 作为执行错误抛出。后端无关：WebView2 `ExecuteScript` 与 CDP
/// `Runtime.evaluate(returnByValue)` 的结果都先序列化成这一形态再进来。
pub fn parse_envelope(raw: &str) -> Result<String, AgentBrowserError> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| AgentBrowserError::Internal(format!("Unexpected DOM script result: {raw}")))?;
    let ok = value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if ok {
        Ok(value
            .get("value")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string())
    } else {
        let message = value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("DOM script error")
            .to_string();
        Err(AgentBrowserError::Internal(message))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_script_escapes_selector() {
        let s = click_script("a[href=\"/x\"]");
        assert!(s.contains(r#"document.querySelector("a[href=\"/x\"]")"#));
        assert!(s.contains("el.click()"));
    }

    #[test]
    fn parse_envelope_extracts_value() {
        assert_eq!(
            parse_envelope(r#"{"ok":true,"value":"hello"}"#).unwrap(),
            "hello"
        );
    }

    #[test]
    fn parse_envelope_surfaces_error() {
        let err = parse_envelope(r#"{"ok":false,"error":"boom"}"#).unwrap_err();
        assert!(matches!(err, AgentBrowserError::Internal(m) if m == "boom"));
    }

    #[test]
    fn parse_envelope_rejects_garbage() {
        assert!(parse_envelope("not json").is_err());
        // null 结果（页面导航等）视为失败而非空文本。
        assert!(parse_envelope("null").is_err());
    }
}
