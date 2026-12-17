//! [`EdgeCdpBackend`] 的标签级 CDP 辅助：建标签（等 `file://` 守卫就绪）、导航、求值、鼠标。
//! 会话生命周期在 [`super::backend`]。

use super::super::backend::BackendResult;
use super::super::AgentBrowserError;
use super::backend::{EdgeCdpBackend, EdgeSession, TabState, NAVIGATE_TIMEOUT};
use super::cdp::{CdpClient, CdpEvent};
use serde_json::{json, Value};

/// 新标签附着后启用的 CDP 域。只消费 `Page.loadEventFired`，Cookie 走浏览器级
/// `Storage.*`，不需要 `Network` 域；启用它只会让每个请求事件进广播被逐条 clone。
pub(super) const TAB_ENABLED_DOMAINS: &[&str] = &["Page.enable", "Runtime.enable"];

impl EdgeCdpBackend {
    /// 在会话里新建 target，返回 target id。
    ///
    /// 不再自己 `attachToTarget`：浏览器级自动附加会把新 target 停在调试器上，由
    /// `file://` 守卫挂好 Fetch 再放行，这里直接复用那条会话。等不到就绪就关掉标签报错，
    /// 绝不在没拦截的情况下导航。
    pub(super) async fn create_tab(session: &mut EdgeSession) -> BackendResult<String> {
        let created = session
            .cdp
            .send(
                "Target.createTarget",
                json!({ "url": "about:blank", "newWindow": false }),
                None,
            )
            .await?;
        let target_id = created
            .get("targetId")
            .and_then(Value::as_str)
            .ok_or_else(|| AgentBrowserError::Internal("createTarget: no targetId".into()))?
            .to_string();
        let session_id = match session.file_guard.wait_armed(&target_id).await {
            Ok(session_id) => session_id,
            Err(error) => {
                let _ = session
                    .cdp
                    .send("Target.closeTarget", json!({ "targetId": target_id }), None)
                    .await;
                return Err(error);
            }
        };
        for domain in TAB_ENABLED_DOMAINS {
            session
                .cdp
                .send(domain, json!({}), Some(&session_id))
                .await?;
        }
        if !session.user_agent.is_empty() {
            let _ = session
                .cdp
                .send(
                    "Emulation.setUserAgentOverride",
                    json!({ "userAgent": session.user_agent }),
                    Some(&session_id),
                )
                .await;
        }
        session
            .tabs
            .insert(target_id.clone(), TabState { session_id });
        Ok(target_id)
    }

    pub(super) fn tab_of<'s>(
        session: &'s EdgeSession,
        tab_id: &str,
    ) -> BackendResult<&'s TabState> {
        session
            .tabs
            .get(tab_id)
            .ok_or_else(|| AgentBrowserError::NoTarget(format!("标签 `{tab_id}` 不存在或已关闭")))
    }

    /// 导航并等待 load（超时只记日志）。
    pub(super) async fn navigate(cdp: &CdpClient, tab: &TabState, url: &str) -> BackendResult<()> {
        let mut rx = cdp.subscribe();
        let result = cdp
            .send(
                "Page.navigate",
                json!({ "url": url }),
                Some(&tab.session_id),
            )
            .await?;
        if let Some(err) = result.get("errorText").and_then(Value::as_str) {
            if !err.is_empty() {
                return Err(AgentBrowserError::Internal(format!(
                    "导航失败: {err} ({url})"
                )));
            }
        }
        let sid = tab.session_id.clone();
        let loaded = CdpClient::wait_for_event(&mut rx, NAVIGATE_TIMEOUT, |e: &CdpEvent| {
            e.method == "Page.loadEventFired" && e.session_id.as_deref() == Some(sid.as_str())
        })
        .await;
        if loaded.is_none() {
            tracing::warn!(
                target: "stabledge::agent_browser",
                url,
                "page load event not observed within timeout; continuing"
            );
        }
        Ok(())
    }

    /// `Runtime.evaluate` 并取 `result.value`（已 `returnByValue`）。
    pub(super) async fn evaluate_value(
        cdp: &CdpClient,
        tab: &TabState,
        expression: &str,
    ) -> BackendResult<Value> {
        let result = cdp
            .send(
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true,
                    "userGesture": true,
                }),
                Some(&tab.session_id),
            )
            .await?;
        if let Some(exc) = result.get("exceptionDetails") {
            let text = exc
                .get("exception")
                .and_then(|e| e.get("description"))
                .and_then(Value::as_str)
                .or_else(|| exc.get("text").and_then(Value::as_str))
                .unwrap_or("JavaScript exception");
            return Err(AgentBrowserError::Internal(text.to_string()));
        }
        Ok(result
            .get("result")
            .and_then(|r| r.get("value"))
            .cloned()
            .unwrap_or(Value::Null))
    }

    pub(super) async fn dispatch_mouse(
        cdp: &CdpClient,
        tab: &TabState,
        kind: &str,
        x: f64,
        y: f64,
    ) -> BackendResult<()> {
        let mut params = json!({ "type": kind, "x": x, "y": y, "button": "left", "clickCount": 1 });
        if kind == "mouseMoved" {
            params["button"] = Value::String("none".into());
        }
        cdp.send("Input.dispatchMouseEvent", params, Some(&tab.session_id))
            .await
            .map(|_| ())
    }
}
