//! 用户标签写动作（`target="user"`）的错误码，同步登记在 `docs/error-codes.md` §33。
//!
//! 错误消息一律写成 `"{CODE}: 说明"`，Gateway 原样透传给 sidecar，模型据前缀判断下一步。
//!
//! 只有内嵌浏览器才产生的码标 `cfg(any(feature = "gui", test))`；纯终端宿主只用得到
//! LOGIN_DENIED / EXTERNAL_DENIED，用户标签一律是 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`（见 `headless.rs`）。

/// 编辑区没有可操作的用户标签（未打开、已关闭、对账或切换账号后被清空、标签已休眠，
/// 或岛形态）。提示按情况给出路，见 `target::MissingCase`。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_TAB_MISSING: &str = "BROWSER_USER_TAB_MISSING";
/// 当前形态（岛）下用户页面只读，写动作不可用。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_TAB_READONLY_SURFACE: &str = "BROWSER_USER_TAB_READONLY_SURFACE";
/// `login` / `fill_generated_password` 不能作用于用户标签。
pub const BROWSER_USER_TAB_LOGIN_DENIED: &str = "BROWSER_USER_TAB_LOGIN_DENIED";
/// 外部任务会话（Q315 / Q396）不能读用户标签：那里带着用户自己的登录态。
pub const BROWSER_USER_TAB_EXTERNAL_DENIED: &str = "BROWSER_USER_TAB_EXTERNAL_DENIED";
/// 用户标签当前隐藏，截图做不了（写动作不受影响）。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_TAB_HIDDEN: &str = "BROWSER_USER_TAB_HIDDEN";
/// 选择器没找到元素。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_ELEMENT_NOT_FOUND: &str = "BROWSER_USER_ELEMENT_NOT_FOUND";
/// DevTools 协议调用失败（含页面 JS 抛错）。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_CDP_FAILED: &str = "BROWSER_USER_CDP_FAILED";
/// 写动作等待超时。
#[cfg(any(feature = "gui", test))]
pub const BROWSER_USER_ACTION_TIMEOUT: &str = "BROWSER_USER_ACTION_TIMEOUT";
/// 用户在页面里点击或按键，已接手；本轮 agent 不能再操作该标签。
#[cfg(any(feature = "gui", test))]
pub const USER_TOOK_OVER: &str = "USER_TOOK_OVER";
/// 用户点了「停止」；本轮 agent 不能再操作该标签。
#[cfg(any(feature = "gui", test))]
pub const AGENT_STOPPED_BY_USER: &str = "AGENT_STOPPED_BY_USER";
/// 页面 URL 与 agent 上次已知的不一致（用户导航走了），需先重新读取。
#[cfg(any(feature = "gui", test))]
pub const PAGE_CHANGED: &str = "PAGE_CHANGED";

/// 按统一格式拼错误消息。
pub fn coded(code: &str, detail: impl std::fmt::Display) -> String {
    format!("{code}: {detail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coded_message_starts_with_code() {
        let m = coded(PAGE_CHANGED, "页面已变化");
        assert_eq!(m, "PAGE_CHANGED: 页面已变化");
        for code in [
            BROWSER_USER_TAB_MISSING,
            BROWSER_USER_TAB_READONLY_SURFACE,
            BROWSER_USER_TAB_LOGIN_DENIED,
            BROWSER_USER_TAB_EXTERNAL_DENIED,
            BROWSER_USER_TAB_HIDDEN,
            BROWSER_USER_ELEMENT_NOT_FOUND,
            BROWSER_USER_CDP_FAILED,
            BROWSER_USER_ACTION_TIMEOUT,
            USER_TOOK_OVER,
            AGENT_STOPPED_BY_USER,
        ] {
            assert!(coded(code, "x").starts_with(&format!("{code}: ")));
        }
    }
}
