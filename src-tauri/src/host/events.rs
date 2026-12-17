//! 宿主事件接口：发给谁（[`EmitTarget`]）、怎么发（[`HostEvents`]）、怎么订（[`HostSubscription`]）。
//!
//! 负载在接口上统一是 JSON（`serde_json::Value`），这样 trait 能做成对象安全的
//! `Arc<dyn HostEvents>`。GUI 实现另有泛型直通入口，见 [`emit_json`]。

use serde::Serialize;
use serde_json::Value;
use std::any::Any;
use std::fmt;
use tokio::sync::broadcast;

/// 事件发给谁。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmitTarget {
    /// 所有窗口与宿主内订阅方（GUI 下就是 tauri `emit`）。
    All,
    /// 指定标签的窗口（GUI 下就是 tauri `emit_to(label)`）；宿主内订阅方收不到。
    Window(String),
    /// 只给宿主进程内的订阅方（终端宿主、回环桥），不进任何 webview。
    Bridge,
}

/// 发事件失败。`Display` 原样输出内部消息，保持原日志文本不变。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostEmitError {
    /// 负载序列化失败。
    Serialize(String),
    /// 宿主实现发送失败（GUI 下是 tauri 错误的文本）。
    Emit(String),
}

impl fmt::Display for HostEmitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Serialize(message) | Self::Emit(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for HostEmitError {}

/// 收事件失败。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostRecvError {
    /// 订阅方落后，中间丢了 `skipped` 条。
    Lagged { skipped: u64 },
    /// 发送端已全部关闭。
    Closed,
}

/// 一个事件订阅。丢弃即退订。
pub struct HostSubscription {
    rx: broadcast::Receiver<Value>,
    on_drop: Option<Box<dyn FnOnce() + Send>>,
}

impl HostSubscription {
    /// 由宿主实现构造：`on_drop` 在订阅被丢弃时执行一次（退订）。
    pub fn new(rx: broadcast::Receiver<Value>, on_drop: Box<dyn FnOnce() + Send>) -> Self {
        Self {
            rx,
            on_drop: Some(on_drop),
        }
    }

    /// 等下一条事件负载。
    pub async fn recv(&mut self) -> Result<Value, HostRecvError> {
        self.rx.recv().await.map_err(|error| match error {
            broadcast::error::RecvError::Lagged(skipped) => HostRecvError::Lagged { skipped },
            broadcast::error::RecvError::Closed => HostRecvError::Closed,
        })
    }

    /// 不等待地取一条；当前没有事件时返回 `Ok(None)`。
    pub fn try_recv(&mut self) -> Result<Option<Value>, HostRecvError> {
        match self.rx.try_recv() {
            Ok(value) => Ok(Some(value)),
            Err(broadcast::error::TryRecvError::Empty) => Ok(None),
            Err(broadcast::error::TryRecvError::Lagged(skipped)) => {
                Err(HostRecvError::Lagged { skipped })
            }
            Err(broadcast::error::TryRecvError::Closed) => Err(HostRecvError::Closed),
        }
    }
}

impl Drop for HostSubscription {
    fn drop(&mut self) {
        if let Some(unsubscribe) = self.on_drop.take() {
            unsubscribe();
        }
    }
}

/// 宿主事件能力。
pub trait HostEvents: Send + Sync + 'static {
    /// 发一条事件。
    fn emit(&self, target: EmitTarget, event: &str, payload: Value) -> Result<(), HostEmitError>;
    /// 订阅一个事件名：收得到 [`EmitTarget::All`] 与 `EmitTarget::Bridge`，收不到
    /// [`EmitTarget::Window`]。
    fn subscribe(&self, event: &str) -> HostSubscription;
    /// 供 [`emit_json`] 识别 GUI 实现走直通路径。
    fn as_any(&self) -> &dyn Any;
}

/// 负载转 JSON；失败归为 [`HostEmitError::Serialize`]。
pub fn to_value<T: Serialize>(payload: &T) -> Result<Value, HostEmitError> {
    serde_json::to_value(payload).map_err(|error| HostEmitError::Serialize(error.to_string()))
}

/// 发一条可序列化的事件。
///
/// GUI 实现直接把 `payload` 交给 tauri 序列化（与改造前逐字节一致）；其它实现（含不带
/// `gui` feature 时的终端宿主）先转一次 JSON 再走 [`HostEvents::emit`]。
pub fn emit_json<T: Serialize + Clone>(
    events: &dyn HostEvents,
    target: EmitTarget,
    event: &str,
    payload: T,
) -> Result<(), HostEmitError> {
    #[cfg(feature = "gui")]
    if let Some(gui) = events.as_any().downcast_ref::<super::gui::GuiEvents>() {
        return gui.emit_serialize(target, event, payload);
    }
    let value = to_value(&payload)?;
    events.emit(target, event, value)
}
