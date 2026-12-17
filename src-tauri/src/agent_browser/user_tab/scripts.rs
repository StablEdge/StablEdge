//! 用户标签写动作注入的页面脚本（纯函数，无 IO）。
//!
//! 与 agent 浏览器的脚本不同，这里一律**返回结构化结果**而不是抛错，宿主据此区分
//! 「元素没找到」和「协议失败」，给出不同错误码。

use crate::agent_browser::DOM_RESULT_MAX_CHARS;

/// 结果字段：元素是否找到。
pub const FIELD_FOUND: &str = "found";
/// 结果字段：命中测试是否落在目标元素上（不在则退回 DOM click）。
pub const FIELD_HIT: &str = "hit";

fn js_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// 滚到元素并取中心视口坐标：`{found, hit, x, y}`。
///
/// 编辑区会给页面加 CSS zoom（`browser_fit_zoom_script`）。新版 Chromium 的
/// `getBoundingClientRect` 已按 zoom 换算到视口坐标；为防旧运行时的口径差异，再用
/// `elementFromPoint` 做命中校验，`hit=false` 时宿主退回 DOM `click()`。
pub fn locate_script(selector: &str) -> String {
    let sel = js_string(selector);
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) return {{ {FIELD_FOUND}: false }};
  el.scrollIntoView({{ block: "center", inline: "center" }});
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const at = (r.width || r.height) ? document.elementFromPoint(x, y) : null;
  const hit = !!at && (at === el || el.contains(at));
  return {{ {FIELD_FOUND}: true, {FIELD_HIT}: hit, x, y }};
}})()"#
    )
}

/// DOM 兜底点击：`{found}`。
pub fn dom_click_script(selector: &str) -> String {
    let sel = js_string(selector);
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) return {{ {FIELD_FOUND}: false }};
  el.click();
  return {{ {FIELD_FOUND}: true }};
}})()"#
    )
}

/// 聚焦输入框并全选已有内容（随后 `Input.insertText` 覆盖）：`{found}`。
pub fn focus_select_script(selector: &str) -> String {
    let sel = js_string(selector);
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) return {{ {FIELD_FOUND}: false }};
  el.focus();
  if (typeof el.select === "function") {{ el.select(); }}
  else if (el.isContentEditable) {{
    const range = document.createRange(); range.selectNodeContents(el);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
  }}
  return {{ {FIELD_FOUND}: true }};
}})()"#
    )
}

/// 执行模型给的 JS：支持 Promise（`awaitPromise`），结果转成字符串并截断。
pub fn user_js_script(script: &str) -> String {
    let body = js_string(script);
    format!(
        r#"(async () => {{
  const __r = await (0, eval)({body});
  let out;
  if (__r === undefined) out = "undefined";
  else if (typeof __r === "string") out = __r;
  else {{ try {{ out = JSON.stringify(__r); }} catch (_) {{ out = undefined; }} if (out === undefined) out = String(__r); }}
  return out.slice(0, {max});
}})()"#,
        max = DOM_RESULT_MAX_CHARS
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_escape_selector_and_report_found() {
        for s in [
            locate_script("a[href=\"/x\"]"),
            dom_click_script("a[href=\"/x\"]"),
            focus_select_script("a[href=\"/x\"]"),
        ] {
            assert!(s.contains(r#"document.querySelector("a[href=\"/x\"]")"#));
            assert!(s.contains("found: false"));
        }
        assert!(locate_script("#a").contains("elementFromPoint"));
    }

    #[test]
    fn user_js_awaits_and_truncates() {
        let s = user_js_script("fetch('/x').then(r => r.status)");
        assert!(s.contains("await (0, eval)("));
        assert!(s.contains(&format!("slice(0, {DOM_RESULT_MAX_CHARS})")));
        // 脚本作为字符串字面量（JSON 转义）传给间接 eval，不会拼进包装源码。
        assert!(user_js_script("\"); alert(1); (\"").contains(r#"(0, eval)("\"); alert(1); (\"")"#));
    }
}
