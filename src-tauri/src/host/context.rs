//! 宿主上下文：事件、路径、`AppState` 三项能力的进程级入口，取代全局 `AppHandle`。

use super::constants::{HOST_NOT_REGISTERED, STATE_BEFORE_MANAGE};
use super::events::{emit_json, EmitTarget, HostEmitError, HostEvents};
use super::paths::HostPaths;
use crate::state::AppState;
use serde::Serialize;
use std::sync::{Arc, OnceLock};

/// `AppState` 的来源。GUI 下 `AppState` 由 tauri `manage` 持有、且晚于上下文注册才就绪，
/// 所以这里按需去取，而不是在注册时持有一份。
pub trait HostStateSource: Send + Sync + 'static {
    /// `AppState` 尚未就绪时返回 `None`。
    fn state(&self) -> Option<&AppState>;
}

/// 宿主上下文。
pub struct HostContext {
    events: Arc<dyn HostEvents>,
    paths: Arc<dyn HostPaths>,
    state: Arc<dyn HostStateSource>,
}

impl HostContext {
    pub fn new(
        events: Arc<dyn HostEvents>,
        paths: Arc<dyn HostPaths>,
        state: Arc<dyn HostStateSource>,
    ) -> Self {
        Self {
            events,
            paths,
            state,
        }
    }

    pub fn events(&self) -> &dyn HostEvents {
        self.events.as_ref()
    }

    pub fn paths(&self) -> &dyn HostPaths {
        self.paths.as_ref()
    }

    /// `AppState` 尚未就绪时返回 `None`（对应 tauri `try_state`）。
    pub fn try_state(&self) -> Option<&AppState> {
        self.state.state()
    }

    /// `AppState`；尚未就绪时 panic，文案与 tauri `Manager::state` 相同（对应 tauri `state`）。
    pub fn state(&self) -> &AppState {
        self.try_state().unwrap_or_else(|| {
            panic!(
                "{STATE_BEFORE_MANAGE} {}",
                std::any::type_name::<AppState>()
            )
        })
    }

    /// 发给所有窗口与宿主内订阅方（对应 tauri `emit`）。
    pub fn emit<T: Serialize + Clone>(&self, event: &str, payload: T) -> Result<(), HostEmitError> {
        emit_json(self.events(), EmitTarget::All, event, payload)
    }

    /// 发给指定标签的窗口（对应 tauri `emit_to(label)`）。
    pub fn emit_to<T: Serialize + Clone>(
        &self,
        label: &str,
        event: &str,
        payload: T,
    ) -> Result<(), HostEmitError> {
        emit_json(
            self.events(),
            EmitTarget::Window(label.to_owned()),
            event,
            payload,
        )
    }
}

static CONTEXT: OnceLock<HostContext> = OnceLock::new();

/// 注册进程级上下文；已注册过时不覆盖，返回 `false`。
pub(crate) fn install(context: HostContext) -> bool {
    CONTEXT.set(context).is_ok()
}

/// 取进程级上下文；未注册（理论上仅启动早期与单测）时返回明确错误。
pub fn context() -> Result<&'static HostContext, String> {
    test_override()
        .or_else(|| CONTEXT.get())
        .ok_or_else(|| HOST_NOT_REGISTERED.to_string())
}

#[cfg(not(test))]
fn test_override() -> Option<&'static HostContext> {
    None
}

#[cfg(test)]
thread_local! {
    static TEST_CONTEXT: std::cell::Cell<Option<&'static HostContext>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn test_override() -> Option<&'static HostContext> {
    TEST_CONTEXT.with(std::cell::Cell::get)
}

/// 单测注入：只对当前线程生效，守卫丢弃时恢复原值。注入的上下文会泄漏（单测可接受）。
#[cfg(test)]
pub(crate) fn install_for_test(context: HostContext) -> TestContextGuard {
    let leaked: &'static HostContext = Box::leak(Box::new(context));
    let previous = TEST_CONTEXT.with(|cell| cell.replace(Some(leaked)));
    TestContextGuard { previous }
}

#[cfg(test)]
pub(crate) struct TestContextGuard {
    previous: Option<&'static HostContext>,
}

#[cfg(test)]
impl Drop for TestContextGuard {
    fn drop(&mut self) {
        TEST_CONTEXT.with(|cell| cell.set(self.previous));
    }
}
