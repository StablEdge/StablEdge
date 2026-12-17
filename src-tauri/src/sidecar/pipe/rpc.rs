//! 宿主调 sidecar 的句柄 `SidecarRpc`（与 Me 的约定第 4 条）。
//!
//! 一个句柄绑定一个代际（一次 spawn）。sidecar 退出、管道断、重启后，旧句柄的调用一律回
//! `PIPE_PEER_GONE`（约定里叫 SIDECAR_GONE），message 带代际号和关的原因；要调新的 sidecar 就从
//! [`super::lifecycle::current`] 或 `Ready` 事件后重新取句柄。
//!
//! 超时：`call` 的 `timeout` 作为 `deadline_ms` 发过去，sidecar 取它和方法登记超时里较短的一个，所以
//! 调用方只能缩短、不能延长（§1.6）。流式按空闲算：`idle` 内没有新 `chunk` 就取消并回 `PIPE_TIMEOUT`。

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::calls::{self, CallSpec, ChannelBlob, Outgoing, StreamItem};
use super::conn::Shared;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_session as spec;

#[derive(Clone)]
pub(crate) struct SidecarRpc {
    shared: Arc<Shared>,
    generation: u64,
}

/// 一次流式调用。丢弃时没收完就自动 `cancel`。
pub(crate) struct PipeStream {
    inner: Outgoing,
    /// `None`：不设空闲超时（SSE 长流由上层自己的静默回收管）。
    idle: Option<Duration>,
}

impl PipeStream {
    /// 下一项；`None` 表示流正常结束。
    pub(crate) async fn next(&mut self) -> Option<Result<StreamItem, PipeErr>> {
        self.inner.next(self.idle).await
    }

    pub(crate) fn cancel(&mut self) {
        self.inner.cancel();
    }
}

impl SidecarRpc {
    pub(super) fn new(shared: Arc<Shared>, generation: u64) -> Self {
        Self { shared, generation }
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    pub(crate) fn is_alive(&self) -> bool {
        self.shared.closed_error().is_none()
    }

    /// 请 sidecar 优雅退出（`shutdown` 通知，对齐稿 v0.1 §4.2）：它跑完收尾后自己退出。
    pub(crate) fn request_shutdown(&self) {
        self.shared
            .send_ctrl(&Msg::note(spec::methods::SHUTDOWN, Value::Null));
    }

    /// 宿主主动关管道（停 sidecar 前）：sidecar 读到 EOF 后自行退出，在途调用回 `PIPE_PEER_GONE`。
    pub(crate) fn shutdown(&self, reason: &str) {
        self.shared.close(PipeErr::new(codes::PEER_GONE, reason));
    }

    fn gone(&self, err: PipeErr) -> PipeErr {
        if self.is_alive() {
            return err;
        }
        let message = format!("sidecar generation {} is gone ({err})", self.generation);
        PipeErr::new(codes::PEER_GONE, message)
    }

    async fn open(
        &self,
        method: &str,
        params: Value,
        blob: Option<ChannelBlob>,
        deadline: Option<Duration>,
    ) -> Result<Outgoing, PipeErr> {
        let spec = CallSpec {
            method,
            params,
            meta: None,
            deadline,
            blob,
        };
        calls::start(&self.shared, spec)
            .await
            .map_err(|e| self.gone(e))
    }

    /// 一问一答。被调方回了流（`chunk`）算协议用错，取消并回 `PIPE_PROTOCOL_ERROR`（不断管道）。
    pub(crate) async fn call(
        &self,
        method: &str,
        params: Value,
        blob: Option<ChannelBlob>,
        timeout: Duration,
    ) -> Result<Value, PipeErr> {
        let mut call = self.open(method, params, blob, Some(timeout)).await?;
        let Ok(first) = tokio::time::timeout(timeout, call.next(None)).await else {
            call.cancel();
            return Err(PipeErr::new(
                codes::TIMEOUT,
                format!("{method} timed out after {timeout:?}"),
            ));
        };
        match first {
            Some(Ok(StreamItem::Done(value))) => Ok(value),
            Some(Err(err)) => Err(err),
            Some(Ok(_)) | None => {
                call.cancel();
                Err(PipeErr::protocol(format!(
                    "{method} answered a unary call with a stream"
                )))
            }
        }
    }

    /// 流式调用：先拿到流，再逐项 `next`。
    pub(crate) async fn stream(
        &self,
        method: &str,
        params: Value,
        blob: Option<ChannelBlob>,
        idle: Duration,
    ) -> Result<PipeStream, PipeErr> {
        self.open_stream(method, params, blob, None, Some(idle))
            .await
    }

    /// 流式调用的通用入口：`deadline` 作为 `deadline_ms` 发给 sidecar（整次调用的上限），
    /// `idle` 是宿主这边两项之间的最长等待。
    pub(crate) async fn open_stream(
        &self,
        method: &str,
        params: Value,
        blob: Option<ChannelBlob>,
        deadline: Option<Duration>,
        idle: Option<Duration>,
    ) -> Result<PipeStream, PipeErr> {
        let inner = self.open(method, params, blob, deadline).await?;
        Ok(PipeStream { inner, idle })
    }
}
