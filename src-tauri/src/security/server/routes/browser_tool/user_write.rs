//! `target="user"` 写动作的响应拼装（handler 本体仍在 `browser_tool.rs`，门禁先于这里执行）。
//!
//! 页面操作全部在 [`crate::agent_browser::user_tab`]；这里只调服务、映射错误、拼消息。

use super::types::{
    map_error, BrowserToolMessageResponse, BrowserToolOpenRequest, BrowserToolUserWriteResponse,
};
use super::write_gate::{guard as write_guard, GateIds, WriteAction};
use crate::agent_browser::service;
use crate::agent_browser::user_tab::target::deny_external_user_tab;
use crate::agent_browser::user_tab::{run_user_write, UserWrite};
use crate::issues::external_gate::gate_thread;
use crate::security::error::SecurityError;
use crate::security::server::SecurityState;
use axum::response::{IntoResponse, Response};
use axum::Json;

/// 响应里 `target` 的 wire 值。
const TARGET_USER: &str = "user";

fn message_for(write: &UserWrite<'_>, tab_id: &str, url: &str) -> String {
    let what = match write {
        UserWrite::Click { selector } => format!("已点击: {selector}"),
        UserWrite::Type { selector, .. } => format!("已在 '{selector}' 中输入"),
        UserWrite::PressKey { key } => format!("已按键: {key}"),
        UserWrite::Js { .. } => "已执行脚本".to_string(),
        UserWrite::Navigate { .. } => "已导航".to_string(),
        UserWrite::Scroll { .. } => "已滚动".to_string(),
    };
    format!("{what}（用户标签 {tab_id}，当前页面 {url}）")
}

/// 在用户标签上执行写动作并返回统一响应。写闸门之后再过一次与读共用的外部会话判定
/// （[`deny_external_user_tab`]，没有 thread 也拒）。
pub(super) async fn user_write(
    state: &SecurityState,
    req: &impl GateIds,
    write: UserWrite<'_>,
) -> Result<Response, SecurityError> {
    let (gate, thread_id) = req.gate_ids();
    deny_external_user_tab(state.user_root(), gate_thread(gate, thread_id))
        .await
        .map_err(map_error)?;
    let message_write = write;
    let outcome = run_user_write(&state.agent_browser, thread_id, write)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolUserWriteResponse {
        message: message_for(&message_write, &outcome.tab_id, &outcome.url),
        tab_id: outcome.tab_id,
        url: outcome.url,
        target: TARGET_USER,
        text: outcome.value,
    })
    .into_response())
}

/// `navigate` 的 `target="user"` 分支：导航用户标签是写动作，先过写闸门（内含执行封顶）再执行。
/// agent 自己浏览器的导航仍是读动作，留在 handler 里只过执行封顶。
pub(super) async fn navigate_user(
    state: &SecurityState,
    req: &BrowserToolOpenRequest,
) -> Result<Response, SecurityError> {
    write_guard(state, req, WriteAction::Navigate).await?;
    user_write(state, req, UserWrite::Navigate { url: &req.url }).await
}

/// agent 自己浏览器上的 `press_key`（login 内部早已在用，这里给模型直接调用）。
pub(super) async fn agent_press_key(
    state: &SecurityState,
    thread_id: &str,
    tab_id: Option<&str>,
    key: &str,
) -> Result<Response, SecurityError> {
    let tab = service::resolve_target(&state.agent_browser, thread_id, tab_id)
        .await
        .map_err(map_error)?;
    service::backend_of(&state.agent_browser)
        .await
        .press_key(thread_id, &tab, key)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse {
        message: format!("已按键: {key}"),
    })
    .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_names_tab_and_url_but_not_typed_text() {
        let m = message_for(
            &UserWrite::Type {
                selector: "#q",
                text: "secret-text",
            },
            "b1",
            "https://a.example/",
        );
        assert!(m.contains("#q") && m.contains("b1") && m.contains("https://a.example/"));
        assert!(!m.contains("secret-text"));
        let js = message_for(
            &UserWrite::Js {
                script: "document.cookie",
            },
            "b1",
            "u",
        );
        assert!(!js.contains("document.cookie"));
    }

    /// CDP 失败、超时、元素不存在：错误码原样进 Gateway 错误体，状态码非 2xx，不会被当成成功。
    /// 用户标签的 CDP 只有图形版有（纯终端回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`，见 `user_tab::headless`）。
    #[cfg(feature = "gui")]
    #[test]
    fn user_write_failures_surface_codes_not_success() {
        use crate::agent_browser::user_tab::cdp::{cdp_failed, timed_out, CDP_TIMEOUT};
        use crate::agent_browser::user_tab::codes::{
            coded, BROWSER_USER_ACTION_TIMEOUT, BROWSER_USER_CDP_FAILED,
            BROWSER_USER_ELEMENT_NOT_FOUND,
        };
        use crate::agent_browser::AgentBrowserError;
        let cases = [
            (cdp_failed("0x80004005"), BROWSER_USER_CDP_FAILED),
            (timed_out(CDP_TIMEOUT), BROWSER_USER_ACTION_TIMEOUT),
            (
                AgentBrowserError::Validation(coded(BROWSER_USER_ELEMENT_NOT_FOUND, "#nope")),
                BROWSER_USER_ELEMENT_NOT_FOUND,
            ),
        ];
        for (error, code) in cases {
            let mapped = map_error(error);
            let message = mapped.error_body()["error"]["message"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            assert!(message.contains(&format!("{code}: ")), "{message}");
            assert!(!mapped.into_response().status().is_success(), "{code}");
        }
    }

    /// 在用户标签上 login / fill_generated_password：请求带 `target="user"` 时返回 LOGIN_DENIED。
    #[test]
    fn vault_actions_on_user_tab_are_login_denied() {
        use super::super::types::{
            ensure_no_user_login, BrowserToolFillGeneratedPasswordRequest, BrowserToolLoginRequest,
        };
        use crate::agent_browser::user_tab::codes::BROWSER_USER_TAB_LOGIN_DENIED;
        let login: BrowserToolLoginRequest =
            serde_json::from_str(r#"{"thread_id":"t1","domain":"a.example","target":"user"}"#)
                .unwrap();
        let fill: BrowserToolFillGeneratedPasswordRequest = serde_json::from_str(
            r##"{"thread_id":"t1","domain":"a.example","username":"u","password_selector":"#p","target":"user"}"##,
        )
        .unwrap();
        for (target, action) in [
            (login.target, "login"),
            (fill.target, "fill_generated_password"),
        ] {
            let err = ensure_no_user_login(target, action).unwrap_err();
            assert!(
                matches!(&err, SecurityError::Validation(m) if m.starts_with(&format!("{BROWSER_USER_TAB_LOGIN_DENIED}: "))),
                "{action}: {err}"
            );
        }
    }
}
