//! 登录表单填充脚本（WebView2 `eval` 与 Edge CDP `Runtime.evaluate` 两路共用）。
//!
//! 明文经 JSON 序列化后作为脚本内字符串字面量，转义引号 / 反斜杠 / 换行，避免
//! 用户名或密码内容意外闭合脚本或注入额外 JS。脚本返回 `true`（已填）/ `false`
//! （未找到可见密码框，未改动 DOM）。

/// 生成定向填充脚本。启发式：取页面上第一个可见的
/// `input[type=password]`，在其所属 `<form>`（缺失则整个 `document`）内找最靠
/// 近的用户名类输入框（`type=text/email` 或 `name/id` 含 user/email/account/login
/// 关键字），回填后派发 `input` + `change` 事件（多数前端框架监听这两个事件
/// 才会更新受控组件状态）。找不到密码框时整体放弃，不做任何 DOM 改动。
pub fn autofill_script(username: &str, password: &str) -> String {
    let username_json = serde_json::to_string(username).unwrap_or_else(|_| "\"\"".to_string());
    let password_json = serde_json::to_string(password).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  const USERNAME = {username_json};
  const PASSWORD = {password_json};
  {SET_VALUE_HELPERS}
  const pwInput = Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible);
  if (!pwInput) return false;
  const scope = pwInput.closest("form") || document;
  const userSelector = [
    'input[type="email"]',
    'input[type="text"][name*="user" i]',
    'input[type="text"][name*="email" i]',
    'input[type="text"][name*="account" i]',
    'input[type="text"][name*="login" i]',
    'input[type="text"][id*="user" i]',
    'input[type="text"][id*="email" i]',
    'input[type="text"]',
  ].join(",");
  const userInput = Array.from(scope.querySelectorAll(userSelector)).find(isVisible);
  if (userInput) setValue(userInput, USERNAME);
  setValue(pwInput, PASSWORD);
  return true;
}})();"#
    )
}

/// 按显式选择器填值（注册流程：密码框 + 可选确认框）。返回实际填了几个框。
pub fn fill_by_selectors_script(pairs: &[(&str, &str)]) -> String {
    let entries: Vec<String> = pairs
        .iter()
        .map(|(selector, value)| {
            format!(
                "[{}, {}]",
                serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into()),
                serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
            )
        })
        .collect();
    format!(
        r#"(() => {{
  const PAIRS = [{}];
  {SET_VALUE_HELPERS}
  let filled = 0;
  for (const [selector, value] of PAIRS) {{
    const el = document.querySelector(selector);
    if (!el) continue;
    setValue(el, value);
    filled += 1;
  }}
  return filled;
}})();"#,
        entries.join(", ")
    )
}

/// 页面上是否仍有可见密码框（登录后校验用）。
pub fn password_field_present_script() -> String {
    r#"(() => Array.from(document.querySelectorAll('input[type="password"]'))
  .some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }))();"#
        .to_string()
}

const SET_VALUE_HELPERS: &str = r#"const isVisible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
  };
  const setValue = (el, value) => {
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autofill_script_embeds_credentials_as_escaped_json_literals() {
        let script = autofill_script("alice\"<script>", "p@ss\\word");
        assert!(script.contains("querySelectorAll"));
        assert!(!script.contains("alice\"<script>"));
        assert!(script.contains(&serde_json::to_string("alice\"<script>").unwrap()));
    }

    #[test]
    fn fill_by_selectors_escapes_and_counts() {
        let script = fill_by_selectors_script(&[("#pw", "a\"b"), ("#pw2", "a\"b")]);
        assert!(script.contains(r##"["#pw", "a\"b"]"##));
        assert!(script.contains("return filled"));
    }

    #[test]
    fn probe_script_is_self_contained() {
        assert!(password_field_present_script().contains("password"));
    }
}
