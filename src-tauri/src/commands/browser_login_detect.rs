//! 内嵌浏览器登录表单检测：伪 scheme 上报 + 注入脚本。
//!
//! 与 `commands::browser_download` / `commands::browser_open` 同一套已验证过的
//! "注入脚本用伪 scheme 发 `window.open` → 宿主 `on_new_window` 拦截消费 → `Deny`
//! 原生弹窗" 机制（子 WebView 不挂 Tauri IPC，见 `commands::browser_tab` 模块文档
//! §安全隔离），故本模块**不**引入新的通信通道，只新增一个伪 scheme 分支。
//!
//! **V1 范围**：只上报"这个标签当前页面有可见登录表单"（`tab_id` + 域名），
//! **不**从表单里读取用户已输入的账号/密码——避免把候选明文塞进 URL 在多层
//! 回调间传递的安全隧道，也避免和"检测 / 记住新密码"这条更复杂的产品语义
//! 纠缠在一起。前端收到事件后调用 `browser_credential_find_for_domain` 查询
//! 保管箱里是否已有该域名的账号，有则展示"使用已保存账号自动登录"提示条，
//! 用户点击后走 `browser_credential_autofill` 定向填充（见该命令模块）。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter};

use crate::ipc::constants::{events, windows as win_labels};
use crate::ipc::payloads::BrowserTabLoginFormDetectedPayload;

/// 登录表单检测上报用的宿主伪 scheme。
pub const LOGIN_DETECT_SCHEME: &str = "stabledge-login-detect";

/// 若 `target` 命中 [`LOGIN_DETECT_SCHEME`]，解析出 `domain` 查询参数。
///
/// 拆成纯函数（不依赖 `AppHandle`）便于单测；`Some("")` 表示命中 scheme 但缺
/// `domain` 参数（调用方应视为"已消费但不发事件"）。
fn extract_login_domain(target: &url::Url) -> Option<String> {
    if target.scheme() != LOGIN_DETECT_SCHEME {
        return None;
    }
    Some(
        target
            .query_pairs()
            .find(|(k, _)| k == "domain")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default(),
    )
}

/// 若 `target` 是注入脚本发出的
/// `stabledge-login-detect://tab?domain=...` 请求，则消费并发出
/// [`events::BROWSER_TAB_LOGIN_FORM_DETECTED`]。
///
/// 返回 `true` 表示该新窗口请求已被本模块消费，调用方应 `Deny` 原生弹窗。
pub fn emit_login_form_detected_if_requested(
    app: &AppHandle,
    tab_id: &str,
    target: &url::Url,
) -> bool {
    let Some(domain) = extract_login_domain(target) else {
        return false;
    };
    if domain.is_empty() {
        return true;
    }
    let _ = app.emit_to(
        win_labels::MAIN,
        events::BROWSER_TAB_LOGIN_FORM_DETECTED,
        BrowserTabLoginFormDetectedPayload {
            tab_id: tab_id.to_string(),
            domain,
        },
    );
    true
}

/// 登录表单检测的注入脚本模板：`__STABLEDGE_LOGIN_DETECT_SCHEME__` 占位符由
/// [`login_detect_script`] 替换为 [`LOGIN_DETECT_SCHEME`]，避免 scheme 字面量
/// 在脚本与 Rust 分支散落两份（同 `browser_tab::browser_nav_intercept_script`
/// 的占位符约定）。
///
/// 检测策略：初始扫描 + `MutationObserver` 增量扫描页面上可见的
/// `input[type=password]`；命中后通过 `window.open` 发一次伪 scheme 请求并
/// 置位 `reported` 标志，同一次页面加载内不重复上报（避免 SPA 场景下 DOM 抖动
/// 造成刷屏）。
const LOGIN_DETECT_SCRIPT_TEMPLATE: &str = r#"
(() => {
  const SCHEME = "__STABLEDGE_LOGIN_DETECT_SCHEME__://";
  let reported = false;

  const isVisible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
  };

  const reportIfLoginFormPresent = () => {
    if (reported) return;
    const hasVisiblePasswordField = Array.from(
      document.querySelectorAll('input[type="password"]')
    ).some(isVisible);
    if (!hasVisiblePasswordField) return;
    reported = true;
    try {
      const request = new URL(SCHEME + "tab");
      request.searchParams.set("domain", window.location.hostname);
      window.open(request.href, "_blank", "noopener,noreferrer");
    } catch (_) {
      reported = false;
    }
  };

  reportIfLoginFormPresent();
  if (document.readyState !== "complete") {
    window.addEventListener("load", reportIfLoginFormPresent, { once: true });
  }

  const observer = new MutationObserver(() => reportIfLoginFormPresent());
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
"#;

/// 用 [`LOGIN_DETECT_SCHEME`] 填充 [`LOGIN_DETECT_SCRIPT_TEMPLATE`] 占位符，
/// 得到可注入 `WebviewBuilder::initialization_script` 的脚本。
pub fn login_detect_script() -> String {
    LOGIN_DETECT_SCRIPT_TEMPLATE.replace("__STABLEDGE_LOGIN_DETECT_SCHEME__", LOGIN_DETECT_SCHEME)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 注：本模块不测 `emit_login_form_detected_if_requested` 本体——构造真实
    // `AppHandle` 需要 `tauri::test::mock_builder()`，在 Windows 上会以
    // `STATUS_ENTRYPOINT_NOT_FOUND` 崩溃（见 `lib.rs` / `single_instance.rs`
    // 顶部注释里登记的同一上游已知问题）。核心分支逻辑已抽成不依赖
    // `AppHandle` 的 [`extract_login_domain`] 并在此覆盖。

    #[test]
    fn scheme_constant_is_stable() {
        assert_eq!(LOGIN_DETECT_SCHEME, "stabledge-login-detect");
    }

    #[test]
    fn script_embeds_scheme_constant_not_placeholder() {
        let script = login_detect_script();
        assert!(script.contains("stabledge-login-detect://"));
        assert!(!script.contains("__STABLEDGE_LOGIN_DETECT_SCHEME__"));
    }

    #[test]
    fn ignores_non_matching_scheme() {
        let url = url::Url::parse("https://example.com/login").unwrap();
        assert_eq!(extract_login_domain(&url), None);
    }

    #[test]
    fn matches_scheme_without_domain_param() {
        let url = url::Url::parse("stabledge-login-detect://tab").unwrap();
        assert_eq!(extract_login_domain(&url), Some(String::new()));
    }

    #[test]
    fn matches_scheme_with_domain_param() {
        let url = url::Url::parse("stabledge-login-detect://tab?domain=example.com").unwrap();
        assert_eq!(extract_login_domain(&url), Some("example.com".to_string()));
    }
}
