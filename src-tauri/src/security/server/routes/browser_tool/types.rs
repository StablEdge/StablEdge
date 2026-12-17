//! `/secure/browser_tool/*` 的请求 / 响应类型与错误映射（仅供 [`super`] 的 handler 使用）。

use crate::agent_browser::service::OpenResult;
use crate::agent_browser::{AgentBrowserError, TabInfo};
use crate::security::error::SecurityError;
use crate::security::server::types::AgentOutputInfo;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct BrowserToolOpenRequest {
    pub(super) thread_id: String,
    pub(super) url: String,
    #[serde(default)]
    pub(super) new_tab: bool,
    /// 把会话钉成常驻，豁免空闲回收与并发上限淘汰（`navigate` 不带该字段）。
    #[serde(default)]
    pub(super) keep_alive: bool,
    /// 仅 `navigate` 接受 `user`（导航用户标签）；`open` 带 `user` 拒绝。
    #[serde(default)]
    pub(super) target: ReadTarget,
    /// 判任务约束用的 thread（Q315 执行封顶，见 `exec_gate`）。
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

/// 动作的目标表面：`agent`（缺省，agent 自己的浏览器）或 `user`（用户正在看的页面）。
/// `user` 的写动作（click / type / press_key / js / navigate / scroll）只在工作区形态放开。
#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReadTarget {
    #[default]
    Agent,
    User,
}

/// 管理 agent 自己浏览器的动作（open / tabs / close_tab / close）不接受 `target="user"`。
pub(super) fn ensure_agent_target(target: ReadTarget, action: &str) -> Result<(), SecurityError> {
    if target == ReadTarget::User {
        return Err(SecurityError::Validation(format!(
            "`{action}` 不支持 target=\"user\"：用户标签只支持 text / screenshot / click / type / \
             press_key / js / navigate / scroll"
        )));
    }
    Ok(())
}

/// 保管箱登录 / 填生成密码不能作用于用户标签。
pub(super) fn ensure_no_user_login(target: ReadTarget, action: &str) -> Result<(), SecurityError> {
    use crate::agent_browser::user_tab::codes::{coded, BROWSER_USER_TAB_LOGIN_DENIED};
    if target == ReadTarget::User {
        return Err(SecurityError::Validation(coded(
            BROWSER_USER_TAB_LOGIN_DENIED,
            format!("`{action}` 不能作用于用户标签；请让用户自己登录，或在 agent 浏览器里操作"),
        )));
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolThreadRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    #[serde(default)]
    pub(super) target: ReadTarget,
    /// 关闭后连 profile 目录一起删掉。子代理收尾用：它们的 scope 每次 run 唯一，
    /// 留着就是一堆再也不会被复用的目录。模型走的 `browser.close` 不带这个字段。
    #[serde(default)]
    pub(super) discard_profile: bool,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolTabRequest {
    pub(super) thread_id: String,
    pub(super) tab_id: String,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolSelectorRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) selector: String,
    #[serde(default)]
    pub(super) target: ReadTarget,
    /// 判任务约束用的 thread（sidecar 按 shell 同口径给出），见 `write_gate`。
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolTypeRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) selector: String,
    pub(super) text: String,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolPressKeyRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) key: String,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolJsRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) script: String,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolLoginSharingRequest {
    pub(super) enabled: bool,
    #[serde(default)]
    pub(super) reason: String,
    /// 发起的会话（Q315 执行封顶）；缺失且本机有外部任务时按 fail-closed 拒绝。
    #[serde(default)]
    pub(super) thread_id: Option<String>,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolLoginRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) domain: String,
    /// 同站点有多个 agent 账号时指定用哪个（只去首尾空白、区分大小写）。
    #[serde(default)]
    pub(super) username: Option<String>,
    #[serde(default = "default_true")]
    pub(super) submit: bool,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolFillGeneratedPasswordRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) tab_id: Option<String>,
    pub(super) domain: String,
    pub(super) username: String,
    pub(super) password_selector: String,
    #[serde(default)]
    pub(super) confirm_selector: Option<String>,
    #[serde(default)]
    pub(super) target: ReadTarget,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize)]
pub(crate) struct BrowserToolMessageResponse {
    pub(super) message: String,
}

/// `target="user"` 写动作的响应：作用的标签与动作后的页面 URL；`js` 另带 `text`。
#[derive(Serialize)]
pub(crate) struct BrowserToolUserWriteResponse {
    pub(super) message: String,
    pub(super) tab_id: String,
    pub(super) url: String,
    pub(super) target: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) text: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BrowserToolFillGeneratedPasswordResponse {
    pub(super) message: String,
    pub(super) username: String,
    pub(super) filled_fields: u32,
}

#[derive(Serialize)]
pub(crate) struct BrowserToolOpenResponse {
    pub(super) message: String,
    pub(super) tab_id: String,
    /// 反爬升级 / 仍被拦截等附加说明（已并入 `message`，单独给出便于程序判断）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) notice: Option<String>,
    /// `ask` 模式下该站点还没选过登录态，sidecar 据此弹卡询问。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) login_choice: Option<BrowserToolLoginChoicePrompt>,
}

pub(super) fn open_response(base: String, opened: OpenResult) -> BrowserToolOpenResponse {
    let message = match &opened.notice {
        Some(notice) => format!("{base}\n注意：{notice}"),
        None => base,
    };
    BrowserToolOpenResponse {
        message,
        tab_id: opened.tab_id,
        notice: opened.notice,
        login_choice: opened
            .login_choice
            .map(|prompt| BrowserToolLoginChoicePrompt {
                site: prompt.site,
                embedded: prompt.embedded,
                system_edge: prompt.system_edge.wire(),
            }),
    }
}

#[derive(Serialize)]
pub(crate) struct BrowserToolLoginChoicePrompt {
    pub(super) site: String,
    pub(super) embedded: bool,
    /// `available` / `locked` / `unavailable`。
    pub(super) system_edge: &'static str,
}

#[derive(Deserialize)]
pub(crate) struct BrowserToolLoginChoiceRequest {
    pub(super) thread_id: String,
    /// `embedded` / `system_edge` / `none`。
    pub(super) choice: String,
    #[serde(default)]
    pub(super) gate_thread_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BrowserToolTextResponse {
    pub(super) text: String,
    /// `target="user"` 时附带用户页面的位置信息，agent 据此知道用户在看什么。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) target: Option<&'static str>,
    /// `target="user"` 时用户页面所在的表面：`workspace`（内嵌浏览器标签）或
    /// `system_browser`（岛形态下用户自己的浏览器窗口）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) surface: Option<&'static str>,
    /// 系统浏览器产品名（仅 `surface="system_browser"`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) browser: Option<String>,
}

impl BrowserToolTextResponse {
    pub(super) fn agent(text: String) -> Self {
        Self {
            text,
            url: None,
            title: None,
            target: None,
            surface: None,
            browser: None,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct BrowserToolTabsResponse {
    pub(super) tabs: Vec<TabInfo>,
    pub(super) active_tab: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BrowserToolScreenshotResponse {
    pub(super) path: String,
    pub(super) file_name: String,
    pub(super) file_size: u64,
    pub(super) agent_output: AgentOutputInfo,
    /// `target="user"` 时截的是哪块表面（同 [`BrowserToolTextResponse::surface`]）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) surface: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) browser: Option<String>,
}

/// 把服务层领域错误映射为 Gateway 的 [`SecurityError`]。
///
/// `message` 全程透传，Python 端据此给出可执行原因（而非 `400 Bad Request`）：
/// - `NoTarget` / `Validation` / `Unsupported` / `WebviewNotReady` → 400 校验类；
/// - `Timeout` → 504；`Internal` → 500。
pub(super) fn map_error(error: AgentBrowserError) -> SecurityError {
    match error {
        AgentBrowserError::NoTarget(m)
        | AgentBrowserError::Validation(m)
        | AgentBrowserError::Unsupported(m)
        | AgentBrowserError::WebviewNotReady(m) => SecurityError::Validation(m),
        AgentBrowserError::Timeout(s) => SecurityError::SandboxTimeout(s),
        AgentBrowserError::Internal(m) => SecurityError::SandboxExecution(m),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_target_defaults_to_agent_and_parses_user() {
        let req: BrowserToolThreadRequest = serde_json::from_str(r#"{"thread_id":"t1"}"#).unwrap();
        assert_eq!(req.target, ReadTarget::Agent);
        let req: BrowserToolSelectorRequest =
            serde_json::from_str(r#"{"thread_id":"t1","selector":"body","target":"user"}"#)
                .unwrap();
        assert_eq!(req.target, ReadTarget::User);
        assert!(serde_json::from_str::<BrowserToolThreadRequest>(
            r#"{"thread_id":"t1","target":"system"}"#
        )
        .is_err());
    }

    #[test]
    fn user_target_is_rejected_for_agent_management_actions() {
        assert!(ensure_agent_target(ReadTarget::Agent, "tabs").is_ok());
        let err = ensure_agent_target(ReadTarget::User, "tabs").unwrap_err();
        assert!(matches!(err, SecurityError::Validation(m) if m.contains("tabs")));
    }

    #[test]
    fn write_requests_accept_user_target() {
        let t: BrowserToolTypeRequest = serde_json::from_str(
            r##"{"thread_id":"t1","selector":"#q","text":"x","target":"user"}"##,
        )
        .unwrap();
        assert_eq!(t.target, ReadTarget::User);
        let j: BrowserToolJsRequest =
            serde_json::from_str(r#"{"thread_id":"t1","script":"1","target":"user"}"#).unwrap();
        assert_eq!(j.target, ReadTarget::User);
        let k: BrowserToolPressKeyRequest =
            serde_json::from_str(r#"{"thread_id":"t1","key":"Enter"}"#).unwrap();
        assert_eq!(k.target, ReadTarget::Agent);
        let n: BrowserToolOpenRequest =
            serde_json::from_str(r#"{"thread_id":"t1","url":"a.example","target":"user"}"#)
                .unwrap();
        assert_eq!(n.target, ReadTarget::User);
    }

    #[test]
    fn login_on_user_tab_is_denied_with_code() {
        assert!(ensure_no_user_login(ReadTarget::Agent, "login").is_ok());
        let err = ensure_no_user_login(ReadTarget::User, "login").unwrap_err();
        assert!(
            matches!(err, SecurityError::Validation(m) if m.starts_with("BROWSER_USER_TAB_LOGIN_DENIED: "))
        );
    }
}
