//! 投递环起一轮的公共一段：起成记一次轮链；起轮报错（没登录、没模型、写库失败等）冷却一阵；
//! 起成后租约一直留到这一轮结束（期间这条对话不再认领），结束后补查这条对话。

use tokio::sync::oneshot;

use super::claimer::Lease;
use super::sources::LOG_TARGET;
use crate::tui_bridge::{self, DeliverySpec, StartError, Started, TurnEnd};

/// 起轮的结果。
pub(super) enum Begun {
    Started(Started),
    /// 对话正在跑一轮（用户抢先发了一句等）：释放认领，等它空闲（`agent_thread_idle`）再来。
    Busy,
    /// 起轮报错，带错误码；这条对话已冷却。
    Failed(String),
}

/// 一类来源投完以后这条对话怎么走。
pub(super) enum Flow {
    /// 这类来源没有可投的：试下一类。
    Nothing,
    /// 起了一轮：租约交给 [`hold_until_end`]。
    Started(Started),
    /// 没起成：这一次到此为止。
    Stop,
}

impl Begun {
    pub(super) fn into_flow(self) -> Flow {
        match self {
            Self::Started(started) => Flow::Started(started),
            Self::Busy | Self::Failed(_) => Flow::Stop,
        }
    }

    pub(super) fn segment_id(&self) -> Option<String> {
        match self {
            Self::Started(started) => started.segment_id.clone(),
            Self::Busy | Self::Failed(_) => None,
        }
    }
}

/// 起一轮投递轮。
pub(super) async fn begin(lease: &Lease, spec: DeliverySpec) -> Begun {
    let source = spec.source.as_str();
    match tui_bridge::start_delivery_turn(spec).await {
        Ok(started) => {
            lease.started();
            Begun::Started(started)
        }
        Err(StartError::Busy) => Begun::Busy,
        Err(StartError::Failed(code)) => {
            tracing::warn!(
                target: LOG_TARGET,
                thread_id = %lease.thread_id(),
                source,
                %code,
                "host delivery turn did not start"
            );
            lease.cool_down();
            Begun::Failed(code)
        }
    }
}

/// 租约留到这一轮结束；结束后放掉并补查这条对话（排着的下一封信、下一条回答）。
pub(super) fn hold_until_end(lease: Lease, end: oneshot::Receiver<TurnEnd>) {
    crate::runtime::spawn_background(async move {
        let _ = end.await;
        let thread_id = lease.thread_id().to_owned();
        drop(lease);
        super::kick_thread(&thread_id);
    });
}
