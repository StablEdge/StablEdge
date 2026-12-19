//! 隐藏 WKWebView 后端（[`super::webkit_hidden`]）的纯逻辑：data store 选择与动作脚本包装。
//!
//! 单独成文件是为了让这些规则能脱离 Tauri / AppKit 做单测，也减少与上游合并时的冲突面（M3）。

/// 关闭登录态共享时 agent 专用的 `WKWebsiteDataStore` 标识。
///
/// 固定常量而非随机值：agent 的自有登录态要跨重启存活（对齐 Windows 的
/// `browser_identities/agent/edge/` 目录语义）。
pub(super) const AGENT_DATA_STORE_ID: [u8; 16] = [
    0x51, 0xab, 0x1e, 0xd6, 0x0a, 0x9e, 0x47, 0x21, 0xb8, 0x3c, 0x5d, 0x0f, 0xe2, 0x74, 0x16, 0x9a,
];

/// 支持 `WKWebsiteDataStore dataStoreForIdentifier:` 的最低 Darwin 主版本（macOS 14 = Darwin 23）。
const MIN_DARWIN_FOR_CUSTOM_STORE: u32 = 23;

/// 隐藏窗口挂哪个网站数据存储。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StoreChoice {
    /// 默认 store：与主窗口 / 内嵌标签共享登录态。
    Default,
    /// agent 专属的持久 store（macOS 14+）。
    Agent([u8; 16]),
    /// 非持久 store（macOS 14 以下的隔离方案）。
    Ephemeral,
}

/// 按共享开关与系统版本选 store。
///
/// wry 只在 macOS 14+ 使用 `dataStoreForIdentifier`，更旧的系统会**静默回落默认 store**，
/// 「不共享」就会读到用户的登录态；所以低版本改用非持久 store。版本未知时按「不支持」处理：
/// 宁可不持久，也不能破坏隔离。
pub(super) fn store_choice(shared: bool, darwin_major: Option<u32>) -> StoreChoice {
    if shared {
        StoreChoice::Default
    } else if custom_store_available(darwin_major) {
        StoreChoice::Agent(AGENT_DATA_STORE_ID)
    } else {
        StoreChoice::Ephemeral
    }
}

/// 当前系统能否使用持久的自定义 data store。
pub(super) fn custom_store_available(darwin_major: Option<u32>) -> bool {
    darwin_major.is_some_and(|v| v >= MIN_DARWIN_FOR_CUSTOM_STORE)
}

/// Darwin 主版本读取已提到 [`crate::macos_version`]（内置插件按系统版本加载也要用，保护清单 §38），
/// 这里 re-export，`webkit_hidden` 等原调用方不变。
pub(super) use crate::macos_version::darwin_major;
#[cfg(test)]
use crate::macos_version::parse_darwin_major;

/// 把 fire-and-forget 的动作脚本（`dom::click_script` / `dom::type_script`，元素不存在时
/// throw）包成信封表达式，让隐藏窗口也能拿到执行结果。
///
/// 原先走 `webview.eval` 只发不等，选择器写错时 agent 得到的是「成功」。结果要经
/// `dom::evaluate`（macOS 会外包 `JSON.stringify(...)`），所以这里必须是单个表达式，不能带
/// 语句末尾的 `;`。
pub(super) fn checked_action_script(action: &str) -> String {
    let body = action.trim().trim_end_matches(';');
    format!(
        r#"(() => {{
  try {{
    {body};
    return {{ ok: true, value: "" }};
  }} catch (e) {{
    return {{ ok: false, error: (e && e.message) ? e.message : String(e) }};
  }}
}})()"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::dom;

    /// macOS 14 以下 wry 会忽略 data store 标识、回落默认 store，必须改走非持久 store。
    #[test]
    fn isolation_falls_back_to_ephemeral_store_below_macos_14() {
        assert_eq!(
            store_choice(false, Some(23)),
            StoreChoice::Agent(AGENT_DATA_STORE_ID)
        );
        assert_eq!(
            store_choice(false, Some(25)),
            StoreChoice::Agent(AGENT_DATA_STORE_ID)
        );
        assert_eq!(store_choice(false, Some(22)), StoreChoice::Ephemeral);
        assert_eq!(store_choice(false, None), StoreChoice::Ephemeral);
        assert_eq!(store_choice(true, Some(22)), StoreChoice::Default);
        assert_eq!(store_choice(true, None), StoreChoice::Default);
    }

    #[test]
    fn parses_darwin_release() {
        assert_eq!(parse_darwin_major("23.4.0"), Some(23));
        assert_eq!(parse_darwin_major(" 25.0.0\n"), Some(25));
        assert_eq!(parse_darwin_major(""), None);
        assert_eq!(parse_darwin_major("x.1"), None);
        // 本机能读到内核版本（开发机至少是 macOS 11 = Darwin 20）。
        assert!(darwin_major().is_some_and(|v| v >= 20));
    }

    /// 动作脚本要经 `JSON.stringify(...)` 包装求值，必须是单个表达式，且把异常变成信封。
    #[test]
    fn checked_action_script_is_an_envelope_expression() {
        let script = checked_action_script(&dom::click_script("#go"));
        assert!(script.starts_with("(() => {"));
        assert!(script.ends_with("})()"));
        assert!(script.contains("ok: false"));
        assert!(script.contains("el.click()"));
        assert!(!script.contains("})();;"));
    }
}
