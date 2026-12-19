//! 用户标签写动作：click / type / press_key / js / navigate / scroll。
//!
//! 只在工作区形态放开（[`target::resolve_user_tab`] 先判形态）；标签隐藏时照常执行
//! （DevTools 协议不依赖渲染可见）。每个动作返回作用的 `tab_id` 与动作后的页面 URL。
//! 失败如实报：元素没找到 [`codes::BROWSER_USER_ELEMENT_NOT_FOUND`]，协议失败
//! [`codes::BROWSER_USER_CDP_FAILED`]，超时 [`codes::BROWSER_USER_ACTION_TIMEOUT`]。

use super::cdp::{self, cdp_failed};
use super::codes::{coded, BROWSER_USER_ELEMENT_NOT_FOUND};
use super::events;
use super::scripts::{self, FIELD_FOUND, FIELD_HIT};
use super::target::{resolve_user_tab, UserTab};
pub use super::write::{UserActionOutcome, UserWrite};
use crate::agent_browser::edge::keys::{key_commands, KeyCommand, BROWSER_KEY_UNSUPPORTED};
use crate::agent_browser::scroll::{scroll_script, ScrollOutcome, ScrollSpec};
use crate::agent_browser::service::SharedState;
use crate::agent_browser::AgentBrowserError;
use serde_json::{json, Value};

const CDP_DISPATCH_MOUSE: &str = "Input.dispatchMouseEvent";
const CDP_INSERT_TEXT: &str = "Input.insertText";
const CDP_PAGE_NAVIGATE: &str = "Page.navigate";
/// 用户标签导航只放远端网页；本地文件预览要经编辑区的工作区校验与协议升级，不走这里。
const NAVIGATE_SCHEMES: &[&str] = &["http", "https"];

/// 写动作种类（指示条步骤文案的 i18n key 也取自 [`UserAction::step_key`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserAction {
    Click,
    Type,
    PressKey,
    Js,
    Navigate,
    Scroll,
}

impl UserAction {
    /// 步骤短文案 key（不含页面内容 / 输入文本 / URL 参数）。
    pub fn step_key(self) -> &'static str {
        match self {
            UserAction::Click => "click",
            UserAction::Type => "type",
            UserAction::PressKey => "press_key",
            UserAction::Js => "js",
            UserAction::Navigate => "navigate",
            UserAction::Scroll => "scroll",
        }
    }
}

fn element_missing(selector: &str) -> AgentBrowserError {
    AgentBrowserError::Validation(coded(
        BROWSER_USER_ELEMENT_NOT_FOUND,
        format!("页面上没有匹配 `{selector}` 的元素，请先 text / screenshot 确认页面"),
    ))
}

/// 纯函数：脚本结果里元素是否找到。
pub fn found(value: &Value) -> bool {
    value
        .get(FIELD_FOUND)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// 纯函数：可走真实鼠标事件的坐标（元素找到且命中测试通过）。
pub fn click_point(value: &Value) -> Option<(f64, f64)> {
    if !found(value)
        || !value
            .get(FIELD_HIT)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        return None;
    }
    value
        .get("x")
        .and_then(Value::as_f64)
        .zip(value.get("y").and_then(Value::as_f64))
}

/// 纯函数：一次鼠标事件参数（`mouseMoved` 时 button 为 none）。
pub fn mouse_params(kind: &str, x: f64, y: f64) -> Value {
    let button = if kind == "mouseMoved" { "none" } else { "left" };
    json!({ "type": kind, "x": x, "y": y, "button": button, "clickCount": 1 })
}

/// 纯函数：按键要发的 CDP 命令（与 agent 标签共用 `edge::keys` 的按键表）；
/// 不认识的键名报 `BROWSER_KEY_UNSUPPORTED: …`。
pub fn key_params(key: &str) -> Result<Vec<KeyCommand>, AgentBrowserError> {
    key_commands(key)
        .map_err(|e| AgentBrowserError::Validation(coded(BROWSER_KEY_UNSUPPORTED, e.sentence())))
}

/// 纯函数：校验并归一化导航 URL（只放 http / https，缺 scheme 补 https）。
pub fn navigate_url(raw: &str) -> Result<url::Url, AgentBrowserError> {
    let trimmed = raw.trim();
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = url::Url::parse(&candidate)
        .map_err(|e| AgentBrowserError::Validation(format!("Invalid browser URL: {e}")))?;
    if !NAVIGATE_SCHEMES.contains(&parsed.scheme()) {
        return Err(AgentBrowserError::Validation(format!(
            "用户标签只能导航到 http / https 网页，`{}` 不允许",
            parsed.scheme()
        )));
    }
    Ok(parsed)
}

/// 当前页面 URL（取不到时为空串）。
pub fn current_url(webview: &tauri::Webview) -> String {
    // 不能直接 `webview.url()`：mac 上空白新标签会在主线程 panic 退出（清单 §49）。
    crate::webview_url::current(webview)
        .map(|u| u.to_string())
        .unwrap_or_default()
}

async fn eval(tab: &UserTab, expression: &str) -> Result<Value, AgentBrowserError> {
    cdp::evaluate(tab.webview.clone(), expression).await
}

async fn send(
    tab: &UserTab,
    method: &'static str,
    params: Value,
) -> Result<Value, AgentBrowserError> {
    cdp::call(tab.webview.clone(), method, params).await
}

async fn do_click(tab: &UserTab, selector: &str) -> Result<(), AgentBrowserError> {
    let located = eval(tab, &scripts::locate_script(selector)).await?;
    if !found(&located) {
        return Err(element_missing(selector));
    }
    if let Some((x, y)) = click_point(&located) {
        for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
            send(tab, CDP_DISPATCH_MOUSE, mouse_params(kind, x, y)).await?;
        }
        return Ok(());
    }
    // 不可见 / 被遮挡 / zoom 口径对不上：退回 DOM click。
    if !found(&eval(tab, &scripts::dom_click_script(selector)).await?) {
        return Err(element_missing(selector));
    }
    Ok(())
}

async fn do_type(tab: &UserTab, selector: &str, text: &str) -> Result<(), AgentBrowserError> {
    if !found(&eval(tab, &scripts::focus_select_script(selector)).await?) {
        return Err(element_missing(selector));
    }
    send(tab, CDP_INSERT_TEXT, json!({ "text": text })).await?;
    Ok(())
}

async fn do_press_key(tab: &UserTab, key: &str) -> Result<(), AgentBrowserError> {
    if key.trim().is_empty() {
        return Err(AgentBrowserError::Validation(
            "press_key 需要 key".to_string(),
        ));
    }
    for command in key_params(key)? {
        send(tab, command.method, command.params).await?;
    }
    Ok(())
}

async fn do_js(tab: &UserTab, script: &str) -> Result<String, AgentBrowserError> {
    let value = eval(tab, &scripts::user_js_script(script)).await?;
    Ok(value.as_str().unwrap_or_default().to_string())
}

async fn do_navigate(tab: &UserTab, url: &str) -> Result<(), AgentBrowserError> {
    let target = navigate_url(url)?;
    let result = send(tab, CDP_PAGE_NAVIGATE, json!({ "url": target.as_str() })).await?;
    match result.get("errorText").and_then(Value::as_str) {
        Some(err) if !err.is_empty() => Err(cdp_failed(format!("导航失败: {err}"))),
        _ => Ok(()),
    }
}

async fn do_scroll(tab: &UserTab, spec: ScrollSpec<'_>) -> Result<String, AgentBrowserError> {
    let value = eval(tab, &scroll_script(&spec)).await?;
    ScrollOutcome::from_value(&value).into_result(&spec, element_missing)
}

impl UserWrite<'_> {
    pub fn action(&self) -> UserAction {
        match self {
            UserWrite::Click { .. } => UserAction::Click,
            UserWrite::Type { .. } => UserAction::Type,
            UserWrite::PressKey { .. } => UserAction::PressKey,
            UserWrite::Js { .. } => UserAction::Js,
            UserWrite::Navigate { .. } => UserAction::Navigate,
            UserWrite::Scroll { .. } => UserAction::Scroll,
        }
    }
}

/// 在已解析的标签上执行写动作，返回 js 的原始值 / scroll 的位置说明（其余为 `None`）。
pub(super) async fn perform(
    tab: &UserTab,
    write: &UserWrite<'_>,
) -> Result<Option<String>, AgentBrowserError> {
    match *write {
        UserWrite::Click { selector } => do_click(tab, selector).await.map(|()| None),
        UserWrite::Type { selector, text } => do_type(tab, selector, text).await.map(|()| None),
        UserWrite::PressKey { key } => do_press_key(tab, key).await.map(|()| None),
        UserWrite::Js { script } => do_js(tab, script).await.map(Some),
        UserWrite::Navigate { url } => do_navigate(tab, url).await.map(|()| None),
        UserWrite::Scroll { spec } => do_scroll(tab, spec).await.map(Some),
    }
}

/// 写动作入口：解析用户标签 → 停止 / 接手 / 页面变化检查 → 记步骤 → 执行 → 结果脱敏。
pub async fn run_user_write(
    state: &SharedState,
    thread_id: &str,
    write: UserWrite<'_>,
) -> Result<UserActionOutcome, AgentBrowserError> {
    let tab = resolve_user_tab(state, thread_id).await?;
    events::check_before_write(&tab.tab_id, &current_url(&tab.webview))?;
    events::begin_step(&tab.tab_id, thread_id, write.action().step_key()).await;
    let performed = perform(&tab, &write).await;
    events::note_url(&tab.tab_id, &current_url(&tab.webview));
    let value = match performed? {
        Some(v) => Some(state.read().await.redact(thread_id, v)),
        None => None,
    };
    let url = current_url(&tab.webview);
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        tab = %tab.tab_id,
        action = write.action().step_key(),
        "agent wrote to user tab"
    );
    Ok(UserActionOutcome {
        tab_id: tab.tab_id,
        url,
        value,
    })
}

#[cfg(test)]
mod tests;
