//! 本端发起的调用（对齐稿 v0.1 §1.3～§1.6）：登记 id、发 `req`、可选地按窗口上传附件，
//! 然后逐个收 `chunk`/二进制，直到 `end` 或 `res`。没收完就丢弃时自动发 `cancel`。

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::io::AsyncReadExt;
use tokio::sync::mpsc;

use super::conn::{lock, CallEvent, CallSlot, Shared};
use super::flow::{new_window, CreditBack, StreamOut};
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::flow;
use crate::ipc::sidecar_pipe_codes as codes;

const CHUNK_BYTES: usize = flow::BINARY_CHUNK_BYTES as usize;

/// 随请求附带的二进制。`File` 由管道层按块读、按窗口发，调用方不用管分帧。
pub(crate) enum ChannelBlob {
    Bytes(Vec<u8>),
    File(PathBuf),
}

/// 流里收到的一项。`Done` 是被调方直接回的 `res`（如开流前就出错的 `{status, body}`），之后流结束。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum StreamItem {
    Chunk(Value),
    Binary(Vec<u8>),
    Done(Value),
}

pub(crate) struct CallSpec<'a> {
    pub method: &'a str,
    pub params: Value,
    pub meta: Option<Value>,
    pub deadline: Option<Duration>,
    pub blob: Option<ChannelBlob>,
}

pub(crate) struct Outgoing {
    id: u64,
    shared: Arc<Shared>,
    rx: mpsc::UnboundedReceiver<CallEvent>,
    credit: CreditBack,
    finished: bool,
}

pub(crate) async fn start(shared: &Arc<Shared>, spec: CallSpec<'_>) -> Result<Outgoing, PipeErr> {
    let id = shared.next_id();
    let (tx, rx) = mpsc::unbounded_channel();
    let window = new_window();
    let slot = CallSlot {
        tx,
        next_seq: 0,
        upload_credit: window.clone(),
    };
    lock(&shared.calls).insert(id, slot);
    // `close` 先置关闭标记再清表：登记之后还能看到关闭，就自己撤掉。
    if let Some(err) = shared.closed_error() {
        lock(&shared.calls).remove(&id);
        return Err(err);
    }
    // 先建好句柄：发 `req` 失败时它被丢弃，`Drop` 会把登记撤掉。
    let call = Outgoing {
        id,
        shared: shared.clone(),
        rx,
        credit: CreditBack::new(shared.clone(), id),
        finished: false,
    };
    let req = Msg::Req {
        id,
        method: spec.method.to_owned(),
        params: spec.params,
        meta: spec.meta,
        deadline_ms: spec
            .deadline
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)),
        blob: spec.blob.is_some(),
    };
    shared.send_msg(&req).await?;
    if let Some(blob) = spec.blob {
        let out = StreamOut::new(shared.clone(), id, window);
        tokio::spawn(upload(out, blob));
    }
    Ok(call)
}

async fn upload(out: StreamOut, blob: ChannelBlob) {
    let sent = match blob {
        ChannelBlob::Bytes(bytes) => out.binary(&bytes).await,
        ChannelBlob::File(path) => upload_file(&out, &path).await,
    };
    let result = match sent {
        Ok(()) => out.end().await,
        Err(e) => Err(e),
    };
    // 窗口被关说明调用已结束（回包、取消、管道断），不用再报。
    if let Err(e) = result {
        tracing::debug!(error = %e, "sidecar pipe: blob upload stopped");
    }
}

async fn upload_file(out: &StreamOut, path: &PathBuf) -> Result<(), PipeErr> {
    let read_failed = |e: std::io::Error| {
        PipeErr::new(
            codes::INTERNAL,
            format!("read blob {}: {e}", path.display()),
        )
    };
    let mut file = tokio::fs::File::open(path).await.map_err(read_failed)?;
    let mut buf = vec![0u8; CHUNK_BYTES];
    loop {
        let n = file.read(&mut buf).await.map_err(read_failed)?;
        if n == 0 {
            return Ok(());
        }
        out.binary(&buf[..n]).await?;
    }
}

impl Outgoing {
    pub(crate) fn id(&self) -> u64 {
        self.id
    }

    /// 下一项；`idle` 内没有新东西就取消并回 `PIPE_TIMEOUT`。流正常结束后返回 `None`。
    pub(crate) async fn next(
        &mut self,
        idle: Option<Duration>,
    ) -> Option<Result<StreamItem, PipeErr>> {
        if self.finished {
            return None;
        }
        let event = match idle {
            None => self.rx.recv().await,
            Some(limit) => match tokio::time::timeout(limit, self.rx.recv()).await {
                Ok(event) => event,
                Err(_) => {
                    self.cancel();
                    let err = PipeErr::new(codes::TIMEOUT, format!("no data for {limit:?}"));
                    return Some(Err(err));
                }
            },
        };
        let item = match event {
            None => Err(self.shared.gone()),
            Some(CallEvent::Chunk(data)) => {
                self.credit.consumed_one();
                return Some(Ok(StreamItem::Chunk(data)));
            }
            Some(CallEvent::Binary(bytes)) => {
                self.credit.consumed_one();
                return Some(Ok(StreamItem::Binary(bytes)));
            }
            Some(CallEvent::End) => {
                self.finished = true;
                return None;
            }
            Some(CallEvent::Res(result)) => result.map(StreamItem::Done),
        };
        self.finished = true;
        Some(item)
    }

    /// 主动取消：撤掉登记、发 `cancel`。之后 `next` 返回 `None`。
    pub(crate) fn cancel(&mut self) {
        if self.finished {
            return;
        }
        self.finished = true;
        if let Some(slot) = lock(&self.shared.calls).remove(&self.id) {
            slot.upload_credit.close();
        }
        if self.shared.closed_error().is_none() {
            self.shared.send_ctrl(&Msg::Cancel { id: self.id });
        }
    }
}

impl Drop for Outgoing {
    fn drop(&mut self) {
        self.cancel();
    }
}
