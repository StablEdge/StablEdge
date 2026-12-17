//! 用户标签写动作的入参与结果形状（两种构建共用；执行在图形版的 `actions.rs`，
//! 纯终端宿主在 `headless.rs` 校验后回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`）。

use crate::agent_browser::scroll::ScrollSpec;

/// 一次写动作的入参。
#[derive(Debug, Clone, Copy)]
pub enum UserWrite<'a> {
    Click { selector: &'a str },
    Type { selector: &'a str, text: &'a str },
    PressKey { key: &'a str },
    Js { script: &'a str },
    Navigate { url: &'a str },
    Scroll { spec: ScrollSpec<'a> },
}

/// 写动作的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserActionOutcome {
    pub tab_id: String,
    pub url: String,
    /// `js` 的脚本返回值、`scroll` 的位置说明（已脱敏）。
    pub value: Option<String>,
}
