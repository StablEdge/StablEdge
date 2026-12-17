//! 纯终端宿主的 `target="user"` 写动作：没有编辑区内嵌浏览器，也就没有用户标签。
//!
//! 入参照常校验（`thread_id`），记一条不含内容的日志，然后回
//! [`AGENT_BROWSER_USER_TAB_NEEDS_GUI`]（`docs/error-codes.md` §72.2）。模型据此改用
//! `target="agent"` 的后台 Edge。

use super::codes::coded;
use super::write::{UserActionOutcome, UserWrite};
use crate::agent_browser::service::SharedState;
use crate::agent_browser::{validate_thread_id, AgentBrowserError};

/// 纯终端宿主里用户标签不可用。
pub const AGENT_BROWSER_USER_TAB_NEEDS_GUI: &str = "AGENT_BROWSER_USER_TAB_NEEDS_GUI";

const NEEDS_GUI_HINT: &str =
    "纯终端宿主没有编辑区浏览器，用户自己开的标签页这里看不到；请改用 target=agent 的后台浏览器，\
     或在图形版里操作";

/// 统一的「用户标签需要图形界面」错误。
pub(crate) fn needs_gui() -> AgentBrowserError {
    AgentBrowserError::Unsupported(coded(AGENT_BROWSER_USER_TAB_NEEDS_GUI, NEEDS_GUI_HINT))
}

/// 写动作的名字与参数长度（只记长度，不记选择器、文本、脚本、URL 的内容）。
fn describe(write: &UserWrite<'_>) -> (&'static str, usize) {
    match *write {
        UserWrite::Click { selector } => ("click", selector.chars().count()),
        UserWrite::Type { selector, text } => {
            ("type", selector.chars().count() + text.chars().count())
        }
        UserWrite::PressKey { key } => ("press_key", key.chars().count()),
        UserWrite::Js { script } => ("js", script.chars().count()),
        UserWrite::Navigate { url } => ("navigate", url.chars().count()),
        UserWrite::Scroll { spec } => (
            "scroll",
            spec.selector.map_or(0, |s| s.chars().count())
                + usize::from(spec.direction.is_some())
                + usize::from(spec.amount.is_some()),
        ),
    }
}

/// 写动作入口（纯终端版）：校验 → 记日志 → 回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`。
pub async fn run_user_write(
    _state: &SharedState,
    thread_id: &str,
    write: UserWrite<'_>,
) -> Result<UserActionOutcome, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    let (action, arg_chars) = describe(&write);
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        action,
        arg_chars,
        "user tab write refused: headless host has no embedded browser"
    );
    Err(needs_gui())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::backend::mock::MockBackend;
    use crate::agent_browser::AgentBrowserState;
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn state() -> SharedState {
        Arc::new(RwLock::new(AgentBrowserState::with_backend(Arc::new(
            MockBackend::default(),
        ))))
    }

    #[tokio::test]
    async fn user_write_needs_gui_after_validation() {
        let s = state();
        let err = run_user_write(&s, "../x", UserWrite::Click { selector: "#a" })
            .await
            .unwrap_err();
        assert!(matches!(err, AgentBrowserError::Validation(_)));
        let err = run_user_write(&s, "t1", UserWrite::Js { script: "1" })
            .await
            .unwrap_err();
        assert!(
            matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with(&format!("{AGENT_BROWSER_USER_TAB_NEEDS_GUI}: ")))
        );
    }

    #[test]
    fn describe_counts_chars_without_content() {
        let (action, n) = describe(&UserWrite::Type {
            selector: "#q",
            text: "密码",
        });
        assert_eq!((action, n), ("type", 4));
    }
}
