//! 插件窗口订阅宿主事件的唯一入口（Q140）。
//!
//! `plugin-window-*` 不再拿 `core:default` / `core:event:allow-listen`（见
//! `capabilities/plugin-window.json`）：Tauri 的 event 插件没有按事件名的 scope，给了
//! listen 就能收全部宿主事件（含 `agent_stream`）。这里改由 app 命令
//! `plugin_window_listen` 按白名单代为订阅，再经调用方自己的 `Channel` 推回去。
//!
//! - 只接受 `plugin-window-*` 壳页 webview 调用（按 webview label 判，插件网页子 WebView 不算）；
//! - 一律用 `Window::listen`（目标 = 调用方窗口）：收广播与发给本窗口的 `emit_to`，
//!   收不到发给别的窗口的定向事件；`tauri://focus` / `tauri://blur` 也只来自本窗口；
//! - 退订、推送失败、窗口销毁三处释放；单窗口订阅数有上限，超出时挤掉最早的一条
//!   （壳页意外重载留下的旧订阅不会无限累积）。

use std::collections::BTreeMap;
use std::str::FromStr;
use std::sync::{LazyLock, Mutex, MutexGuard};

#[cfg(feature = "gui")]
use tauri::ipc::{Channel, JavaScriptChannelId};
#[cfg(feature = "gui")]
use tauri::{AppHandle, EventId, Listener, Webview};

use super::guard;
use crate::commands::error::SerializableError;
use crate::ipc::constants::events::{
    PLUGIN_SURFACE_MESSAGE, PLUGIN_WINDOW_CHANGED, PLUGIN_WINDOW_RELAY_EVENT, SYSTEM_THEME_CHANGED,
    UI_THEME_CHANGED,
};
use crate::ipc::constants::windows::is_plugin_window;
use crate::plugin::generated_workspace_protocol::errors as codes;

pub(crate) const LISTEN_COMMAND: &str = "plugin_window_listen";
pub(crate) const UNLISTEN_COMMAND: &str = "plugin_window_unlisten";
/// Tauri 发给窗口自身的焦点事件（`emit_to_window`，只发给该窗口）。
pub(crate) const WINDOW_FOCUS_EVENT: &str = "tauri://focus";
pub(crate) const WINDOW_BLUR_EVENT: &str = "tauri://blur";

/// 插件窗口壳页可订阅的全部宿主事件。新增前先确认 payload 不含别的窗口 / 账号的数据。
pub(crate) const PLUGIN_WINDOW_LISTEN_EVENTS: &[&str] = &[
    // 主题跟随系统（themeStore）
    SYSTEM_THEME_CHANGED,
    // 用户主题切换（payload 只有 themeId / revision，不含主题内容；本账号广播）
    UI_THEME_CHANGED,
    // 同插件窗口列表变化（payload 只含 plugin_id / handle，前端按 plugin_id 投递）
    PLUGIN_WINDOW_CHANGED,
    // W4 窗口间通信：宿主只 `emit_to` 目标窗口
    PLUGIN_SURFACE_MESSAGE,
    // Q459 窗口中继事件：宿主只 `emit_to` 目标窗口，且已按窗口会话复核过授权
    PLUGIN_WINDOW_RELAY_EVENT,
    // 窗口焦点（输入法锚点、按焦点暂停的轮询）
    WINDOW_FOCUS_EVENT,
    WINDOW_BLUR_EVENT,
];

/// 单个插件窗口同时持有的订阅上限。
pub(crate) const MAX_LISTENS_PER_WINDOW: usize = 32;

struct Subscription {
    label: String,
    event_id: EventId,
}

/// 订阅登记表（纯数据，便于单测）。BTreeMap 按 id 升序，最早的订阅排在最前。
#[derive(Default)]
struct Registry {
    next_id: u32,
    entries: BTreeMap<u32, Subscription>,
}

impl Registry {
    fn reserve(&mut self) -> u32 {
        self.next_id = self.next_id.wrapping_add(1);
        self.next_id
    }

    /// 登记一条订阅；该窗口超过上限时移除最早的一条并返回它的 `EventId`。
    fn insert(&mut self, id: u32, label: &str, event_id: EventId) -> Option<EventId> {
        self.entries.insert(
            id,
            Subscription {
                label: label.to_owned(),
                event_id,
            },
        );
        let owned: Vec<u32> = self.ids_of(label);
        if owned.len() <= MAX_LISTENS_PER_WINDOW {
            return None;
        }
        self.entries.remove(&owned[0]).map(|item| item.event_id)
    }

    /// 只释放调用方窗口自己的订阅；别的窗口的 id 当作不存在。
    fn take(&mut self, label: &str, id: u32) -> Option<EventId> {
        let owned = self
            .entries
            .get(&id)
            .is_some_and(|item| item.label == label);
        if !owned {
            return None;
        }
        self.entries.remove(&id).map(|item| item.event_id)
    }

    fn take_window(&mut self, label: &str) -> Vec<EventId> {
        self.ids_of(label)
            .into_iter()
            .filter_map(|id| self.entries.remove(&id).map(|item| item.event_id))
            .collect()
    }

    fn ids_of(&self, label: &str) -> Vec<u32> {
        self.entries
            .iter()
            .filter(|(_, item)| item.label == label)
            .map(|(id, _)| *id)
            .collect()
    }
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

fn registry() -> MutexGuard<'static, Registry> {
    REGISTRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 准入判定（纯函数）：调用方必须是插件窗口壳页，事件必须在白名单里。
/// 拒绝时沿用 invoke 守卫的 `PLUGIN_WINDOW_COMMAND_DENIED`。
pub(crate) fn admit(caller: &str, event: &str) -> Result<&'static str, SerializableError> {
    if !is_plugin_window(caller) {
        return Err(guard::denied(LISTEN_COMMAND));
    }
    PLUGIN_WINDOW_LISTEN_EVENTS
        .iter()
        .copied()
        .find(|name| *name == event)
        .ok_or_else(|| guard::denied(LISTEN_COMMAND))
}

fn channel_invalid() -> SerializableError {
    SerializableError::new(codes::PLUGIN_WORKSPACE_INVALID_REQUEST, "事件通道参数无效")
}

/// 代插件窗口订阅一个白名单事件，事件 payload 经 `channel`（JS `Channel` 序列化出的
/// `__CHANNEL__:<id>`）推回调用方 webview；返回订阅 id。
///
/// `channel` 收字符串而不是 `tauri::ipc::Channel`：codegen 后处理会去掉 tauri-specta
/// globals，`TAURI_CHANNEL` 类型在生成的 TS 里没有定义。
pub(crate) fn listen(
    app: &AppHandle,
    webview: &Webview,
    event: &str,
    channel: &str,
) -> Result<u32, SerializableError> {
    let event = admit(webview.label(), event)?;
    let channel: Channel<serde_json::Value> = JavaScriptChannelId::from_str(channel)
        .map_err(|_| channel_invalid())?
        .channel_on(webview.clone());
    let label = webview.label().to_owned();
    let id = registry().reserve();
    let release_app = app.clone();
    let release_label = label.clone();
    let event_id = webview.window().listen(event, move |raw| {
        let Ok(payload) = serde_json::from_str::<serde_json::Value>(raw.payload()) else {
            return;
        };
        if channel.send(payload).is_err() {
            // 按事件自带的 id 退订：推送可能早于下面的登记，登记表里还查不到。
            registry().take(&release_label, id);
            release_app.unlisten(raw.id());
        }
    });
    let evicted = registry().insert(id, &label, event_id);
    if let Some(stale) = evicted {
        app.unlisten(stale);
    }
    Ok(id)
}

/// 插件窗口退订自己的一条订阅；id 不存在或不属于调用方时静默成功（幂等）。
pub(crate) fn unlisten(app: &AppHandle, caller: &str, id: u32) -> Result<(), SerializableError> {
    if !is_plugin_window(caller) {
        return Err(guard::denied(UNLISTEN_COMMAND));
    }
    release(app, caller, id);
    Ok(())
}

fn release(app: &AppHandle, label: &str, id: u32) {
    let taken = registry().take(label, id);
    if let Some(event_id) = taken {
        app.unlisten(event_id);
    }
}

/// 窗口销毁时释放它的全部订阅（`events::on_destroyed`）。
pub(crate) fn forget_window(app: &AppHandle, label: &str) {
    let taken = registry().take_window(label);
    for event_id in taken {
        app.unlisten(event_id);
    }
}

#[cfg(test)]
#[path = "listen_bridge_tests.rs"]
mod tests;
