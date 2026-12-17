//! Edge CDP 后端用到的纯函数：目录名清洗、UA 处理与注入脚本生成（按键表在 `keys`）。
//! 全部无 IO，便于单测。

/// 把 thread id 变成安全的目录名。
pub fn sanitize_dir_name(thread_id: &str) -> String {
    thread_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

/// 去掉 UA 里的 `Headless` 标记（`HeadlessEdg/…` / `HeadlessChrome/…`）。
pub fn strip_headless_marker(ua: &str) -> String {
    ua.replace("HeadlessEdg/", "Edg/")
        .replace("HeadlessChrome/", "Chrome/")
        .replace("Headless", "")
}

/// 生成「取元素中心视口坐标」脚本，返回 `{x, y}` 或 `null`。
pub fn element_center_script(selector: &str) -> String {
    let sel = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) return null;
  el.scrollIntoView({{ block: "center", inline: "center" }});
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
}})()"#
    )
}

/// 生成「聚焦输入框并全选现有内容」脚本，返回 `true`/抛错。
pub fn focus_and_select_script(selector: &str) -> String {
    let sel = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  const el = document.querySelector({sel});
  if (!el) throw new Error("Element not found: " + {sel});
  el.focus();
  if (typeof el.select === "function") {{ el.select(); }}
  else if (el.isContentEditable) {{
    const range = document.createRange(); range.selectNodeContents(el);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
  }}
  return true;
}})()"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_headless_marker_from_ua() {
        let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/152.0.0.0 Safari/537.36 HeadlessEdg/152.0.0.0";
        let out = strip_headless_marker(ua);
        assert!(!out.contains("Headless"));
        assert!(out.contains("Chrome/152.0.0.0"));
        assert!(out.contains("Edg/152.0.0.0"));
    }

    #[test]
    fn sanitizes_thread_dir_name() {
        assert_eq!(sanitize_dir_name("thread:1/2"), "thread-1-2");
        assert_eq!(sanitize_dir_name("abc_DEF-9"), "abc_DEF-9");
    }

    #[test]
    fn center_and_focus_scripts_escape_selector() {
        let s = element_center_script("a[href=\"/x\"]");
        assert!(s.contains(r#"document.querySelector("a[href=\"/x\"]")"#));
        assert!(s.contains("getBoundingClientRect"));
        let f = focus_and_select_script("#q");
        assert!(f.contains("el.focus()"));
        assert!(f.contains("el.select()"));
    }
}
