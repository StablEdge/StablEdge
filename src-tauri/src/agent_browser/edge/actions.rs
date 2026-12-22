//! [`EdgeCdpBackend`] 的 [`BrowserBackend`] 实现：把七个页面动作 + 按键 + Cookie 同步
//! 映射到 CDP 命令。会话 / 标签生命周期在 [`super::backend`]。

use super::antibot::{blocked_notice, challenge_probe_script, is_challenge_page, Verdict};
use super::backend::{EdgeCdpBackend, TabState};
use super::cdp::CdpClient;
use super::codes::BROWSER_KEY_UNSUPPORTED;
use super::keys::key_commands;
use super::process::EdgeMode;
use super::scripts::{element_center_script, focus_and_select_script};
use crate::agent_browser::backend::{
    BackendKind, BackendResult, BoxFuture, BrowserBackend, OpenOutcome,
};
use crate::agent_browser::cookies::{self, cdp::InjectReport, notes::tagged, CookieRecord};
use crate::agent_browser::{dom, AgentBrowserError};
use base64::Engine;
use serde_json::{json, Value};
use std::time::Instant;

/// 反爬相关的会话级辅助。
impl EdgeCdpBackend {
    /// 导航后探测是否落在拦截页；探测失败（页面脚本被禁等）按未命中处理。
    pub(super) async fn probe_challenge(cdp: &CdpClient, tab: &TabState) -> bool {
        match Self::evaluate_value(cdp, tab, &challenge_probe_script()).await {
            Ok(v) => {
                let title = v.get("title").and_then(Value::as_str).unwrap_or("");
                let text = v.get("text").and_then(Value::as_str).unwrap_or("");
                is_challenge_page(title, text)
            }
            Err(e) => {
                tracing::debug!(
                    target: "stabledge::agent_browser",
                    error = %e,
                    "challenge probe failed; assuming clear"
                );
                false
            }
        }
    }

    /// headless 被拦截达到阈值：以屏外真实窗口重启本 thread 的进程并重新导航。
    /// 旧标签全部作废（`session_restarted = true`）。
    async fn escalate_to_window(
        &self,
        thread_id: &str,
        url: &str,
        host: &str,
    ) -> BackendResult<OpenOutcome> {
        tracing::info!(
            target: "stabledge::agent_browser",
            thread = thread_id,
            host,
            "anti-bot challenge persisted in headless mode; restarting Edge as offscreen window"
        );
        self.shutdown_thread(thread_id).await;
        let session = self
            .start_session(thread_id, EdgeMode::WindowedOffscreen)
            .await?;
        let mut guard = session.lock().await;
        guard.last_used = Instant::now();
        let target_id = Self::create_tab(&mut guard).await?;
        let tab = Self::tab_of(&guard, &target_id)?.clone();
        Self::navigate(&guard.cdp, &tab, url).await?;
        let still_blocked = Self::probe_challenge(&guard.cdp, &tab).await;
        drop(guard);
        // 升级后的命中只计数、不再升级（observe 对 WindowedOffscreen 恒返回 Blocked）。
        let _ = self
            .antibot()
            .observe(thread_id, host, EdgeMode::WindowedOffscreen, still_blocked);
        let notice = if still_blocked {
            format!(
                "{host} 的反爬拦截在 headless 模式下连续触发，已改用真实窗口模式重新打开，但页面仍显示验证页。\
                 本对话之前的标签已全部关闭。请等待几秒后用 text 重新读取，或改用 fetch_page / 其它来源。"
            )
        } else {
            format!(
                "{host} 的反爬拦截在 headless 模式下连续触发，已自动改用真实窗口模式（屏幕外、用户不可见）重新打开并通过。\
                 本对话之前的标签已全部关闭，请以本次返回的 tab_id 继续。"
            )
        };
        Ok(OpenOutcome {
            tab_id: target_id,
            notice: Some(notice),
            session_restarted: true,
        })
    }
}

impl BrowserBackend for EdgeCdpBackend {
    fn kind(&self) -> BackendKind {
        BackendKind::EdgeCdp
    }

    fn open<'a>(
        &'a self,
        thread_id: &'a str,
        url: &'a str,
        reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>> {
        Box::pin(async move {
            let host = cookies::host_of(url);
            let preferred = self.antibot().preferred_mode(host.as_deref());
            let session = self.ensure_session(thread_id, preferred).await?;
            let (target_id, mode, probe) = {
                let mut guard = session.lock().await;
                guard.last_used = Instant::now();
                let target_id = match reuse_tab {
                    Some(existing) if guard.tabs.contains_key(existing) => existing.to_string(),
                    _ => Self::create_tab(&mut guard).await?,
                };
                let tab = Self::tab_of(&guard, &target_id)?.clone();
                Self::navigate(&guard.cdp, &tab, url).await?;
                let probe = Self::probe_challenge(&guard.cdp, &tab).await;
                (target_id, guard.process.mode, probe)
            };

            let Some(host) = host else {
                return Ok(OpenOutcome::tab(target_id));
            };
            let verdict = self.antibot().observe(thread_id, &host, mode, probe);
            match verdict {
                Verdict::Clear => Ok(OpenOutcome::tab(target_id)),
                Verdict::Blocked { hits } => Ok(OpenOutcome {
                    tab_id: target_id,
                    notice: Some(blocked_notice(&host, hits, mode)),
                    session_restarted: false,
                }),
                Verdict::Escalate { .. } => self.escalate_to_window(thread_id, url, &host).await,
            }
        })
    }

    fn click<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            let tab = Self::tab_of(&guard, tab_id)?.clone();
            let cdp = guard.cdp.clone();
            drop(guard);

            let center = Self::evaluate_value(&cdp, &tab, &element_center_script(selector)).await?;
            let coords = center
                .get("x")
                .and_then(Value::as_f64)
                .zip(center.get("y").and_then(Value::as_f64));
            if let Some((x, y)) = coords {
                let real = async {
                    Self::dispatch_mouse(&cdp, &tab, "mouseMoved", x, y).await?;
                    Self::dispatch_mouse(&cdp, &tab, "mousePressed", x, y).await?;
                    Self::dispatch_mouse(&cdp, &tab, "mouseReleased", x, y).await
                }
                .await;
                if real.is_ok() {
                    return Ok(());
                }
            }
            // 元素不可见 / 真实事件失败：回退 DOM click（缺失元素时脚本抛错）。
            Self::evaluate_value(&cdp, &tab, &dom::click_script(selector))
                .await
                .map(|_| ())
        })
    }

    fn type_text<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            let tab = Self::tab_of(&guard, tab_id)?.clone();
            let cdp = guard.cdp.clone();
            drop(guard);

            Self::evaluate_value(&cdp, &tab, &focus_and_select_script(selector)).await?;
            cdp.send(
                "Input.insertText",
                json!({ "text": text }),
                Some(&tab.session_id),
            )
            .await?;
            Ok(())
        })
    }

    fn evaluate<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        script: String,
    ) -> BoxFuture<'a, BackendResult<String>> {
        Box::pin(async move {
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            let tab = Self::tab_of(&guard, tab_id)?.clone();
            let cdp = guard.cdp.clone();
            drop(guard);

            let value = Self::evaluate_value(&cdp, &tab, &script).await?;
            serde_json::to_string(&value)
                .map_err(|e| AgentBrowserError::Internal(format!("serialize eval result: {e}")))
        })
    }

    fn screenshot_png<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>> {
        Box::pin(async move {
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            let tab = Self::tab_of(&guard, tab_id)?.clone();
            let cdp = guard.cdp.clone();
            drop(guard);

            let result = cdp
                .send(
                    "Page.captureScreenshot",
                    json!({ "format": "png", "captureBeyondViewport": false }),
                    Some(&tab.session_id),
                )
                .await?;
            let data = result
                .get("data")
                .and_then(Value::as_str)
                .ok_or_else(|| AgentBrowserError::Internal("captureScreenshot: no data".into()))?;
            base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|e| AgentBrowserError::Internal(format!("decode screenshot: {e}")))
        })
    }

    fn close_tab<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            if guard.tabs.remove(tab_id).is_some() {
                let _ = guard
                    .cdp
                    .send("Target.closeTarget", json!({ "targetId": tab_id }), None)
                    .await;
            }
            Ok(())
        })
    }

    fn set_keep_alive<'a>(&'a self, thread_id: &'a str, keep_alive: bool) -> BoxFuture<'a, ()> {
        Box::pin(self.mark_keep_alive(thread_id, keep_alive))
    }

    fn close_all<'a>(&'a self, thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.shutdown_thread(thread_id).await;
            Ok(())
        })
    }

    fn press_key<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        key: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            // 先查表：不认识的键名直接报错，不发任何事件。
            let commands = key_commands(key).map_err(|e| {
                AgentBrowserError::Validation(tagged(BROWSER_KEY_UNSUPPORTED, &e.sentence()))
            })?;
            let session = self.session_for(thread_id).await?;
            let mut guard = session.lock().await;
            guard.last_used = Instant::now();
            let tab = Self::tab_of(&guard, tab_id)?.clone();
            let cdp = guard.cdp.clone();
            drop(guard);

            for command in commands {
                cdp.send(command.method, command.params, Some(&tab.session_id))
                    .await?;
            }
            Ok(())
        })
    }

    /// Windows：与内嵌 WebView2 经 `CookieManager` 双向同步。
    ///
    /// macOS 图形版：与内嵌 WKWebView 的 `WKHTTPCookieStore` 双向同步（`cookies::webkit`，mac 分支 §74）。
    /// 纯终端宿主没有内嵌浏览器，如实返回 `false`，设置页据此标注「暂不支持」（M3）。
    fn supports_cookie_sync(&self) -> bool {
        !cfg!(target_os = "macos") || cfg!(feature = "gui")
    }

    fn engine_name(&self) -> Option<String> {
        Some(super::locate::product_name_for_exe(&self.exe).to_string())
    }

    fn supports_isolated_profile(&self) -> bool {
        true
    }

    fn intercepts_file_requests(&self) -> bool {
        true
    }

    fn set_profile_override<'a>(
        &'a self,
        thread_id: &'a str,
        dir: Option<std::path::PathBuf>,
    ) -> BoxFuture<'a, bool> {
        Box::pin(self.override_profile(thread_id, dir))
    }

    fn set_cookies<'a>(
        &'a self,
        thread_id: &'a str,
        cookies: Vec<CookieRecord>,
    ) -> BoxFuture<'a, BackendResult<InjectReport>> {
        Box::pin(async move {
            if cookies.is_empty() {
                return Ok(InjectReport::default());
            }
            // 进程级注入（作用于默认 browser context），可以在标签创建之前调用。
            let session = self.ensure_session(thread_id, EdgeMode::Headless).await?;
            let cdp = {
                let mut guard = session.lock().await;
                guard.last_used = Instant::now();
                guard.cdp.clone()
            };
            Ok(super::cookie_inject::inject_via_cdp(cdp, &cookies).await)
        })
    }

    fn get_cookies<'a>(
        &'a self,
        thread_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<CookieRecord>>> {
        Box::pin(async move {
            let Some(session) = self.sessions.lock().await.get(thread_id).cloned() else {
                return Ok(Vec::new());
            };
            let cdp = {
                let mut guard = session.lock().await;
                guard.last_used = Instant::now();
                guard.cdp.clone()
            };
            let result = cdp.send("Storage.getCookies", json!({}), None).await?;
            Ok(cookies::cdp::from_cdp_cookies(&result))
        })
    }

    fn shutdown_all<'a>(&'a self) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let threads: Vec<String> = self.sessions.lock().await.keys().cloned().collect();
            for thread in threads {
                self.shutdown_thread(&thread).await;
            }
            Ok(())
        })
    }
}
