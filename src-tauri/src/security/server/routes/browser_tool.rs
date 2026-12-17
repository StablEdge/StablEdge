//! `/secure/browser_tool/*` 路由（**薄转发层**）。
//!
//! sidecar 的 `browser_*` 工具经 Security Gateway 表达意图，这些 handler 只做三件事：
//! 反序列化请求、调用 [`crate::agent_browser::service`]、把领域结果 / 错误映射成
//! JSON 响应。截图 / JS 求值 / 落盘 / 会话解析全部在服务层与 `agent_browser` 子
//! 模块完成（见 `docs/工程化强制性要求.md` §7.1）。

use super::super::SecurityState;
use crate::agent_browser::service;
use crate::agent_browser::user_tab::UserWrite;
use crate::security::error::SecurityError;
use axum::response::{IntoResponse, Response};
use axum::{extract::State, Json};

mod exec_gate;
mod file_gate;
mod read_gate;
mod screenshot_response;
mod scroll;
mod types;
mod user_write;
mod vault;
mod write_gate;
use exec_gate::guard as exec_guard;
use read_gate::effective_read_target;
use screenshot_response::screenshot_response;
use scroll::BrowserToolScrollRequest;
use types::*;
use vault::{mark_legacy_vault_pending, vault_key, BrowserToolLoginResponse};
use write_gate::{guard as write_guard, WriteAction};

/// `POST /secure/browser_tool/open`.
pub(crate) async fn browser_tool_open(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolOpenRequest>,
) -> Result<Json<BrowserToolOpenResponse>, SecurityError> {
    ensure_agent_target(req.target, "open")?;
    exec_guard(&state, &req).await?;
    let opened = file_gate::open_agent(&state, &req, req.new_tab, req.keep_alive).await?;
    let message = format!(
        "已在 agent 浏览器打开（标签 {}）: {}",
        opened.tab_id, req.url
    );
    Ok(Json(open_response(message, opened)))
}

/// `POST /secure/browser_tool/login_choice`：用户在询问卡上为当前页面站点选了登录态来源。
///
/// 只由 sidecar 在用户作答后调用（不是模型可选的动作）；记住选择并重新加载当前页。
pub(crate) async fn browser_tool_login_choice(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolLoginChoiceRequest>,
) -> Result<Json<BrowserToolMessageResponse>, SecurityError> {
    exec_guard(&state, &req).await?;
    let choice = crate::agent_browser::settings::SiteLoginChoice::parse(&req.choice)
        .ok_or_else(|| SecurityError::Validation(format!("未知的登录态来源 `{}`", req.choice)))?;
    let message = service::apply_login_choice(&state.agent_browser, &req.thread_id, choice)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse { message }))
}

/// `POST /secure/browser_tool/navigate`.
pub(crate) async fn browser_tool_navigate(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolOpenRequest>,
) -> Result<Response, SecurityError> {
    if req.target == ReadTarget::User {
        // 导航用户标签是写动作，写闸门在 user_write::navigate_user 里过。
        return user_write::navigate_user(&state, &req).await;
    }
    exec_guard(&state, &req).await?;
    let opened = file_gate::open_agent(&state, &req, false, false).await?;
    Ok(Json(open_response(
        format!("已导航（标签 {}）: {}", opened.tab_id, req.url),
        opened,
    ))
    .into_response())
}

/// `POST /secure/browser_tool/click`.
pub(crate) async fn browser_tool_click(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolSelectorRequest>,
) -> Result<Response, SecurityError> {
    write_guard(&state, &req, WriteAction::Click).await?;
    if req.target == ReadTarget::User {
        let write = UserWrite::Click {
            selector: &req.selector,
        };
        return user_write::user_write(&state, &req, write).await;
    }
    service::click(
        &state.agent_browser,
        &req.thread_id,
        req.tab_id.as_deref(),
        &req.selector,
    )
    .await
    .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse {
        message: format!("已点击: {}", req.selector),
    })
    .into_response())
}

/// `POST /secure/browser_tool/type`.
pub(crate) async fn browser_tool_type(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolTypeRequest>,
) -> Result<Response, SecurityError> {
    write_guard(&state, &req, WriteAction::Type).await?;
    if req.target == ReadTarget::User {
        let write = UserWrite::Type {
            selector: &req.selector,
            text: &req.text,
        };
        return user_write::user_write(&state, &req, write).await;
    }
    service::type_text(
        &state.agent_browser,
        &req.thread_id,
        req.tab_id.as_deref(),
        &req.selector,
        &req.text,
    )
    .await
    .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse {
        message: format!("已在 '{}' 中输入", req.selector),
    })
    .into_response())
}

/// `POST /secure/browser_tool/press_key`：向焦点元素派发一次按键。
pub(crate) async fn browser_tool_press_key(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolPressKeyRequest>,
) -> Result<Response, SecurityError> {
    write_guard(&state, &req, WriteAction::PressKey).await?;
    if req.target == ReadTarget::User {
        let write = UserWrite::PressKey { key: &req.key };
        return user_write::user_write(&state, &req, write).await;
    }
    user_write::agent_press_key(&state, &req.thread_id, req.tab_id.as_deref(), &req.key).await
}

/// `POST /secure/browser_tool/scroll`：用户标签过写闸门，agent 自己的浏览器只过执行封顶。
pub(crate) async fn browser_tool_scroll(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolScrollRequest>,
) -> Result<Response, SecurityError> {
    match req.target {
        ReadTarget::User => write_guard(&state, &req, WriteAction::Scroll).await?,
        ReadTarget::Agent => exec_guard(&state, &req).await?,
    }
    scroll::scroll(&state, &req).await
}

/// `POST /secure/browser_tool/text`.
pub(crate) async fn browser_tool_get_text(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolSelectorRequest>,
) -> Result<Json<BrowserToolTextResponse>, SecurityError> {
    exec_guard(&state, &req).await?;
    if effective_read_target(&state, &req, req.target).await? == ReadTarget::User {
        let snapshot =
            service::read_user_page(&state.agent_browser, &req.thread_id, Some(&req.selector))
                .await
                .map_err(map_error)?;
        return Ok(Json(BrowserToolTextResponse {
            text: snapshot.text,
            url: Some(snapshot.url),
            title: Some(snapshot.title),
            target: Some("user"),
            surface: Some(snapshot.surface.wire()),
            browser: (!snapshot.browser.is_empty()).then_some(snapshot.browser),
        }));
    }
    let text = service::get_text(
        &state.agent_browser,
        &req.thread_id,
        req.tab_id.as_deref(),
        &req.selector,
    )
    .await
    .map_err(map_error)?;
    Ok(Json(BrowserToolTextResponse::agent(text)))
}

/// `POST /secure/browser_tool/js`.
pub(crate) async fn browser_tool_execute_js(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolJsRequest>,
) -> Result<Response, SecurityError> {
    write_guard(&state, &req, WriteAction::Js).await?;
    if req.target == ReadTarget::User {
        let write = UserWrite::Js {
            script: &req.script,
        };
        return user_write::user_write(&state, &req, write).await;
    }
    let text = service::execute_js(
        &state.agent_browser,
        &req.thread_id,
        req.tab_id.as_deref(),
        &req.script,
    )
    .await
    .map_err(map_error)?;
    Ok(Json(BrowserToolTextResponse::agent(text)).into_response())
}

/// `POST /secure/browser_tool/screenshot`.
pub(crate) async fn browser_tool_screenshot(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolThreadRequest>,
) -> Result<Json<BrowserToolScreenshotResponse>, SecurityError> {
    exec_guard(&state, &req).await?;
    let conversations_dir = state.conversations_dir();
    let (outcome, surface, browser) = match effective_read_target(&state, &req, req.target).await? {
        ReadTarget::User => {
            let shot = service::screenshot_user_page(
                &state.agent_browser,
                &conversations_dir,
                &req.thread_id,
            )
            .await
            .map_err(map_error)?;
            (shot.outcome, Some(shot.surface.wire()), shot.browser)
        }
        ReadTarget::Agent => (
            service::screenshot(
                &state.agent_browser,
                &conversations_dir,
                &req.thread_id,
                req.tab_id.as_deref(),
            )
            .await
            .map_err(map_error)?,
            None,
            String::new(),
        ),
    };
    Ok(Json(screenshot_response(outcome, surface, browser)))
}

/// `POST /secure/browser_tool/tabs`.
pub(crate) async fn browser_tool_tabs(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolThreadRequest>,
) -> Result<Json<BrowserToolTabsResponse>, SecurityError> {
    ensure_agent_target(req.target, "tabs")?;
    exec_guard(&state, &req).await?;
    let outcome = service::list_tabs(&state.agent_browser, &req.thread_id)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolTabsResponse {
        tabs: outcome.tabs,
        active_tab: outcome.active_tab,
    }))
}

/// `POST /secure/browser_tool/switch_tab`.
pub(crate) async fn browser_tool_switch_tab(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolTabRequest>,
) -> Result<Json<BrowserToolMessageResponse>, SecurityError> {
    exec_guard(&state, &req).await?;
    service::switch_tab(&state.agent_browser, &req.thread_id, &req.tab_id)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse {
        message: format!("已切换到标签: {}", req.tab_id),
    }))
}

/// `POST /secure/browser_tool/close_tab`.
pub(crate) async fn browser_tool_close_tab(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolThreadRequest>,
) -> Result<Json<BrowserToolMessageResponse>, SecurityError> {
    ensure_agent_target(req.target, "close_tab")?;
    exec_guard(&state, &req).await?;
    let message = service::close_tab(&state.agent_browser, &req.thread_id, req.tab_id.as_deref())
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse { message }))
}

/// `POST /secure/browser_tool/login_sharing`.
///
/// 只有经过安全确认卡批准的 `set_login_sharing` 动作才会到这里（门禁在 Python
/// `requires_agent_safety_confirmation`）；Host 侧再记一条 info 日志留痕。
pub(crate) async fn browser_tool_login_sharing(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolLoginSharingRequest>,
) -> Result<Json<BrowserToolMessageResponse>, SecurityError> {
    exec_guard(&state, &req).await?;
    tracing::info!(
        target: "stabledge::agent_browser",
        enabled = req.enabled,
        reason = %req.reason,
        "agent requested login sharing toggle"
    );
    let message = service::set_login_sharing(&state.agent_browser, req.enabled)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse { message }))
}

/// `POST /secure/browser_tool/login`：用保管箱里 agent 自有账号填登录表单。
/// 密码明文不进响应；无账号时 `needs_credentials`（agent 走 `ask_user(input_kind="credential")`），
/// 多个账号且未指定 `username` 时 `needs_account_choice`（响应带候选用户名）。
pub(crate) async fn browser_tool_login(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolLoginRequest>,
) -> Result<Json<BrowserToolLoginResponse>, SecurityError> {
    ensure_no_user_login(req.target, "login")?;
    write_guard(&state, &req, WriteAction::Login).await?;
    let vault = vault_key(&state)?;
    let had_legacy_key = vault.2.is_some();
    let outcome = service::login(
        &state.agent_browser,
        vault,
        &req.thread_id,
        req.tab_id.as_deref(),
        (req.domain.as_str(), req.username.as_deref()).into(),
        req.submit,
    )
    .await
    .map_err(map_error)?;
    if had_legacy_key {
        mark_legacy_vault_pending(&state)?;
    }
    Ok(Json(vault::login_response(outcome, &req)))
}

/// `POST /secure/browser_tool/fill_generated_password`：注册流程生成强密码并入库。
pub(crate) async fn browser_tool_fill_generated_password(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolFillGeneratedPasswordRequest>,
) -> Result<Json<BrowserToolFillGeneratedPasswordResponse>, SecurityError> {
    ensure_no_user_login(req.target, "fill_generated_password")?;
    write_guard(&state, &req, WriteAction::FillGeneratedPassword).await?;
    let (key_id, key, legacy_key) = vault_key(&state)?;
    let had_legacy_key = legacy_key.is_some();
    let outcome = service::fill_generated_password(
        &state.agent_browser,
        key_id,
        key,
        legacy_key,
        &req.thread_id,
        req.tab_id.as_deref(),
        service::GeneratedPasswordForm {
            domain: &req.domain,
            username: &req.username,
            password_selector: &req.password_selector,
            confirm_selector: req.confirm_selector.as_deref(),
        },
    )
    .await
    .map_err(map_error)?;
    if had_legacy_key {
        mark_legacy_vault_pending(&state)?;
    }
    Ok(Json(BrowserToolFillGeneratedPasswordResponse {
        message: format!(
            "已为 {} 的账号 {} 生成强密码并填入 {} 个输入框，密码已存入保管箱（待首次登录验证）",
            req.domain, outcome.username, outcome.filled_fields
        ),
        username: outcome.username,
        filled_fields: outcome.filled_fields,
    }))
}

/// `POST /secure/browser_tool/close`.
pub(crate) async fn browser_tool_close(
    State(state): State<SecurityState>,
    Json(req): Json<BrowserToolThreadRequest>,
) -> Result<Json<BrowserToolMessageResponse>, SecurityError> {
    ensure_agent_target(req.target, "close")?;
    exec_guard(&state, &req).await?;
    let message = service::close(&state.agent_browser, &req.thread_id, req.discard_profile)
        .await
        .map_err(map_error)?;
    Ok(Json(BrowserToolMessageResponse { message }))
}
