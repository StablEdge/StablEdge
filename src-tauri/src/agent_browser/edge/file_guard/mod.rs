//! 页面内 `file://` 请求守卫：每个 Edge 会话一个，挂在 CDP 的守卫事件通道上。
//!
//! 覆盖面（依据见 `docs/agent-browser-edge-cdp.md`「file:// 守卫」，Edge 157 实测）：
//! - 浏览器级 `Target.setAutoAttach{waitForDebuggerOnStart, flatten}`：新标签、`window.open`
//!   弹窗创建后先停住，等这里挂好 `Fetch` 才放行（[`attach`]）；
//! - 每个 page / iframe 会话再开一次自动附加，跨进程 iframe（OOPIF）同样先停住；
//! - 每个附加会话 `Fetch.enable{urlPattern:"file://*"}`：顶层跳转、iframe、img / script / css、
//!   fetch / XHR 都在请求阶段暂停，交给 [`paused`] 裁决；
//! - 启动前已存在的 target（初始标签、内置扩展页）也逐个挂 Fetch，全部挂好才算就绪
//!   （[`existing`]）；就绪前会话不登记，宿主不会向任何 target 发导航。
//! - 下载整体禁用（`Browser.setDownloadBehavior{deny}`）。
//!
//! fail closed：事件通道取不到、浏览器级自动附加或下载禁用失败、已存在的 target 到时限既没挂好
//! 又关不掉 → 会话启动失败（`BROWSER_FILE_GUARD_UNAVAILABLE`，进程被杀）；某个 target 的 Fetch
//! 启用失败 → 不放行（不调 `runIfWaitingForDebugger`）并关掉它；标签等不到就绪 → 关标签报错；
//! 裁决出错 → `Fetch.failRequest`。

mod attach;
mod existing;
#[cfg(test)]
mod existing_tests;
mod paused;
#[cfg(test)]
mod tests;

use super::super::backend::BackendResult;
use super::super::file_access::codes::{
    DOWNLOAD_BEHAVIOR_DENY, ERROR_FILE_GUARD_NOT_ARMED, ERROR_FILE_GUARD_UNAVAILABLE,
    FETCH_FILE_URL_PATTERN, FETCH_REQUEST_STAGE, GUARD_READY_TIMEOUT, TARGET_ARM_TIMEOUT,
};
use super::super::file_access::SharedFileJudge;
use super::super::AgentBrowserError;
use super::cdp::{CdpClient, GuardEvent};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, Notify};
use tokio::time::Instant;

/// 守卫消费的 CDP 事件名（[`super::cdp::GUARD_EVENT_METHODS`] 由它们组成）。
pub const EVENT_ATTACHED: &str = "Target.attachedToTarget";
pub const EVENT_DETACHED: &str = "Target.detachedFromTarget";
pub const EVENT_REQUEST_PAUSED: &str = "Fetch.requestPaused";

/// 浏览器级与会话级共用的自动附加参数：新 target 一律先停住、打平到同一条连接。
fn auto_attach_params() -> Value {
    json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true })
}

/// `Fetch.enable` 参数：只拦 `file://`，只在请求阶段。
fn fetch_enable_params() -> Value {
    json!({ "patterns": [{ "urlPattern": FETCH_FILE_URL_PATTERN, "requestStage": FETCH_REQUEST_STAGE }] })
}

fn not_armed(detail: &str) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("{ERROR_FILE_GUARD_NOT_ARMED}: {detail}"))
}

/// 整个会话的守卫没能就绪：与入口拒绝「后端拦不住」同一个错误码，模型看到的口径一致。
fn guard_unavailable(detail: &str) -> AgentBrowserError {
    AgentBrowserError::Unsupported(format!("{ERROR_FILE_GUARD_UNAVAILABLE}: {detail}"))
}

/// 某个 target 的守卫状态。
#[derive(Debug, Clone, PartialEq, Eq)]
enum ArmState {
    /// Fetch 已启用并放行，值为附加会话 id。
    Armed(String),
    /// 启用失败，target 已被关闭（或保持停住）。
    Failed,
}

#[derive(Debug, Default)]
struct ArmTable {
    states: Mutex<HashMap<String, ArmState>>,
    changed: Notify,
}

impl ArmTable {
    fn mark(&self, target_id: &str, state: ArmState) {
        self.lock().insert(target_id.to_string(), state);
        self.changed.notify_waiters();
    }

    fn get(&self, target_id: &str) -> Option<ArmState> {
        self.lock().get(target_id).cloned()
    }

    /// 等 `target_id` 有结论（挂好或失败）；到 `deadline` 还没有就返回 `None`。
    async fn wait_settled(&self, target_id: &str, deadline: Instant) -> Option<ArmState> {
        loop {
            // 先登记唤醒再查表，避免查表与 notify 之间漏掉一次通知。
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if let Some(state) = self.get(target_id) {
                return Some(state);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || tokio::time::timeout(remaining, notified).await.is_err() {
                return None;
            }
        }
    }

    fn forget(&self, target_id: Option<&str>, session_id: Option<&str>) {
        self.lock().retain(|target, state| {
            let same_target = target_id == Some(target.as_str());
            let same_session =
                matches!(state, ArmState::Armed(sid) if session_id == Some(sid.as_str()));
            !(same_target || same_session)
        });
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, ArmState>> {
        self.states
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// 守卫任务共享的上下文。
struct GuardContext {
    thread_id: String,
    judge: SharedFileJudge,
    arms: Arc<ArmTable>,
}

/// 一个 Edge 会话的 `file://` 守卫句柄。
#[derive(Debug)]
pub struct FileGuard {
    arms: Arc<ArmTable>,
}

impl FileGuard {
    /// 启动守卫：开启浏览器级自动附加、禁用下载、等启动前已存在的 target 全部挂好。
    /// 返回 `Ok` 即就绪；返回错误时调用方必须关掉进程：没挂上守卫的浏览器不能交出去用。
    pub async fn start(
        cdp: Arc<CdpClient>,
        thread_id: &str,
        judge: SharedFileJudge,
    ) -> BackendResult<Self> {
        Self::start_within(cdp, thread_id, judge, GUARD_READY_TIMEOUT).await
    }

    /// [`Self::start`] 的实现，就绪时限可注入（单测用短时限覆盖超时分支）。
    async fn start_within(
        cdp: Arc<CdpClient>,
        thread_id: &str,
        judge: SharedFileJudge,
        ready_timeout: Duration,
    ) -> BackendResult<Self> {
        let events = cdp
            .take_guard_events()
            .ok_or_else(|| guard_unavailable("guard event channel already taken"))?;
        let arms = Arc::new(ArmTable::default());
        let context = Arc::new(GuardContext {
            thread_id: thread_id.to_string(),
            judge,
            arms: arms.clone(),
        });
        tokio::spawn(run(cdp.clone(), events, context));
        cdp.send("Target.setAutoAttach", auto_attach_params(), None)
            .await
            .map_err(|error| guard_unavailable(&format!("browser auto-attach failed: {error}")))?;
        // 实测下载请求会先被 Fetch 暂停判定；仍整体禁掉，下载能把文件复制到别处，
        // 不能只靠「每条下载路径都经过 Fetch」这一个假设。Agent 浏览器没有任何功能依赖下载。
        cdp.send(
            "Browser.setDownloadBehavior",
            json!({ "behavior": DOWNLOAD_BEHAVIOR_DENY }),
            None,
        )
        .await
        .map_err(|error| guard_unavailable(&format!("denying downloads failed: {error}")))?;
        existing::settle(&cdp, &arms, ready_timeout).await?;
        Ok(Self { arms })
    }

    /// 等 `target_id` 挂好守卫，返回它的附加会话 id；失败或超时报错（调用方负责关标签）。
    pub async fn wait_armed(&self, target_id: &str) -> BackendResult<String> {
        let deadline = Instant::now() + TARGET_ARM_TIMEOUT;
        match self.arms.wait_settled(target_id, deadline).await {
            Some(ArmState::Armed(session_id)) => Ok(session_id),
            Some(ArmState::Failed) => Err(not_armed("Fetch interception failed")),
            None => Err(not_armed("target was not attached in time")),
        }
    }
}

/// 守卫主循环：每个事件起一个任务，慢的判定不拖住别的请求。管道断开时通道关闭、循环结束。
async fn run(
    cdp: Arc<CdpClient>,
    mut events: mpsc::UnboundedReceiver<GuardEvent>,
    context: Arc<GuardContext>,
) {
    while let Some(event) = events.recv().await {
        match event.method.as_str() {
            EVENT_ATTACHED => {
                tokio::spawn(attach::arm(cdp.clone(), context.clone(), event));
            }
            EVENT_REQUEST_PAUSED => {
                tokio::spawn(paused::decide(cdp.clone(), context.clone(), event));
            }
            EVENT_DETACHED => context.arms.forget(
                event.params.get("targetId").and_then(Value::as_str),
                event.params.get("sessionId").and_then(Value::as_str),
            ),
            _ => {}
        }
    }
}
