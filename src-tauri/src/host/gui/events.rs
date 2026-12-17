//! GUI 事件实现：[`EmitTarget`] 落到 tauri 事件系统，Bridge 落到进程内总线。
//!
//! 映射是写死的（[`tauri_target`]）：
//!
//! | `EmitTarget` | tauri | 宿主内订阅方 |
//! |---|---|---|
//! | `All` | `emit`（`EventTarget::Any`） | 收得到（`AppHandle::listen` 的 App 目标收 Any） |
//! | `Window(label)` | `emit_to(label)`（`EventTarget::AnyLabel`） | 收不到 |
//! | `Bridge` | 不发 | 收得到（走 [`BridgeBus`]） |
//!
//! Bridge 不映射成任何 tauri 目标：tauri 2.10 `event/listener.rs` 的
//! `match_any_or_filter` 让 `EventTarget::Any` 的监听者无条件收到事件，而前端
//! `listen` 默认目标就是 Any，所以不存在「webview 收不到」的 tauri 目标。

use super::super::bus::BridgeBus;
use super::super::constants::{HOST_LOG_TARGET, HOST_SUBSCRIPTION_CAPACITY};
use super::super::events::{to_value, EmitTarget, HostEmitError, HostEvents, HostSubscription};
use serde::Serialize;
use serde_json::Value;
use std::any::Any;
use tauri::{AppHandle, Emitter, EventTarget, Listener, Runtime};
use tokio::sync::broadcast;

/// 宿主内订阅方收到原始负载的回调。
pub type RawHandler = Box<dyn Fn(&str) + Send + 'static>;

/// GUI 实现用到的 tauri 能力；单测用假实现替换。
pub trait TauriSide: Clone + Send + Sync + 'static {
    /// 按 tauri 目标发事件；`EventTarget::Any` 走 `emit`，其余走 `emit_to`。
    fn send_to<S: Serialize + Clone>(
        &self,
        target: EventTarget,
        event: &str,
        payload: S,
    ) -> Result<(), String>;
    /// 以 App 目标监听（对应 `AppHandle::listen`），返回监听 id。
    fn listen_app(&self, event: &str, handler: RawHandler) -> u32;
    /// 取消监听。
    fn drop_listener(&self, id: u32);
}

impl<R: Runtime> TauriSide for AppHandle<R> {
    fn send_to<S: Serialize + Clone>(
        &self,
        target: EventTarget,
        event: &str,
        payload: S,
    ) -> Result<(), String> {
        let sent = match target {
            EventTarget::Any => Emitter::emit(self, event, payload),
            other => Emitter::emit_to(self, other, event, payload),
        };
        sent.map_err(|error| error.to_string())
    }

    fn listen_app(&self, event: &str, handler: RawHandler) -> u32 {
        Listener::listen(self, event.to_owned(), move |raw: tauri::Event| {
            handler(raw.payload())
        })
    }

    fn drop_listener(&self, id: u32) {
        Listener::unlisten(self, id);
    }
}

/// `EmitTarget` → tauri 目标；`None` 表示不进 tauri（只走进程内总线）。
pub fn tauri_target(target: &EmitTarget) -> Option<EventTarget> {
    match target {
        EmitTarget::All => Some(EventTarget::Any),
        EmitTarget::Window(label) => Some(EventTarget::labeled(label.as_str())),
        EmitTarget::Bridge => None,
    }
}

/// GUI 事件实现。
pub struct GuiHostEvents<W: TauriSide> {
    side: W,
    bus: BridgeBus,
}

impl<W: TauriSide> GuiHostEvents<W> {
    pub fn new(side: W) -> Self {
        Self {
            side,
            bus: BridgeBus::default(),
        }
    }

    /// 泛型直通入口：负载原样交给 tauri 序列化（与改造前逐字节一致）。
    pub fn emit_serialize<S: Serialize + Clone>(
        &self,
        target: EmitTarget,
        event: &str,
        payload: S,
    ) -> Result<(), HostEmitError> {
        match tauri_target(&target) {
            Some(tauri) => self
                .side
                .send_to(tauri, event, payload)
                .map_err(HostEmitError::Emit),
            None => {
                let value = to_value(&payload)?;
                self.bus.publish(event, &value);
                Ok(())
            }
        }
    }
}

impl<W: TauriSide> HostEvents for GuiHostEvents<W> {
    fn emit(&self, target: EmitTarget, event: &str, payload: Value) -> Result<(), HostEmitError> {
        self.emit_serialize(target, event, payload)
    }

    fn subscribe(&self, event: &str) -> HostSubscription {
        let (sender, receiver) = broadcast::channel(HOST_SUBSCRIPTION_CAPACITY);
        let bus_id = self.bus.attach(event, sender.clone());
        let listened = event.to_owned();
        let listener_id = self.side.listen_app(
            event,
            Box::new(move |raw: &str| forward(&listened, &sender, raw)),
        );
        let side = self.side.clone();
        let bus = self.bus.clone();
        let detached = event.to_owned();
        HostSubscription::new(
            receiver,
            Box::new(move || {
                side.drop_listener(listener_id);
                bus.detach(&detached, bus_id);
            }),
        )
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// tauri 监听回调：原始 JSON 文本解析后转给订阅方；不是 JSON 时记日志丢弃。
fn forward(event: &str, sender: &broadcast::Sender<Value>, raw: &str) {
    match serde_json::from_str::<Value>(raw) {
        Ok(value) => {
            let _ = sender.send(value);
        }
        Err(error) => {
            tracing::warn!(target: HOST_LOG_TARGET, event, %error, "drop host event with non-JSON payload");
        }
    }
}
