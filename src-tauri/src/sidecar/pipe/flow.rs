//! 流控（对齐稿 v0.1 §1.5）：发送方每发一帧占窗口一格，窗口用完就等；接收方每消费半个窗口回一个
//! `credit`。回包流和附件上传共用这两样。

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::Semaphore;

use super::conn::{Shared, WINDOW};
use super::frame;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::flow;
use crate::ipc::sidecar_pipe_codes as codes;

const CHUNK_BYTES: usize = flow::BINARY_CHUNK_BYTES as usize;

/// 一个流的发送端：`chunk`、二进制块、`end` 共用一个 `seq` 计数，每帧占一格窗口。
#[derive(Clone)]
pub(crate) struct StreamOut {
    shared: Arc<Shared>,
    id: u64,
    seq: Arc<AtomicU32>,
    window: Arc<Semaphore>,
}

impl StreamOut {
    pub(super) fn new(shared: Arc<Shared>, id: u64, window: Arc<Semaphore>) -> Self {
        Self {
            shared,
            id,
            seq: Arc::default(),
            window,
        }
    }

    /// 已发出的帧数，也是 `end` 要带的 `seq`。
    pub(super) fn sent(&self) -> u32 {
        self.seq.load(Ordering::Relaxed)
    }

    /// 窗口被关：管道关了回关的原因，否则是对端取消了这次调用。
    fn stopped(&self) -> PipeErr {
        match self.shared.closed_error() {
            Some(err) => err,
            None => PipeErr::new(codes::CANCELLED, "stream cancelled by peer"),
        }
    }

    async fn take_slot(&self) -> Result<u32, PipeErr> {
        let permit = self.window.acquire().await.map_err(|_| self.stopped())?;
        permit.forget();
        Ok(self.seq.fetch_add(1, Ordering::Relaxed))
    }

    /// 发一段 JSON（`chunk.data`）。
    pub(crate) async fn chunk(&self, data: Value) -> Result<(), PipeErr> {
        let seq = self.take_slot().await?;
        self.shared
            .send_msg(&Msg::Chunk {
                id: self.id,
                seq,
                data,
            })
            .await
    }

    /// 发原始字节，超过块大小的拆成多帧。
    pub(crate) async fn binary(&self, bytes: &[u8]) -> Result<(), PipeErr> {
        for part in bytes.chunks(CHUNK_BYTES) {
            let seq = self.take_slot().await?;
            self.shared
                .send_data(frame::encode_binary(self.id, seq, part)?)
                .await?;
        }
        Ok(())
    }

    /// 流正常结束。`end` 不占窗口。
    pub(super) async fn end(&self) -> Result<(), PipeErr> {
        self.shared
            .send_msg(&Msg::End {
                id: self.id,
                seq: self.sent(),
            })
            .await
    }
}

/// 一个流的接收端：每消费半个窗口回一个 `credit`。
pub(super) struct CreditBack {
    shared: Arc<Shared>,
    id: u64,
    consumed: u32,
}

impl CreditBack {
    pub(super) fn new(shared: Arc<Shared>, id: u64) -> Self {
        Self {
            shared,
            id,
            consumed: 0,
        }
    }

    pub(super) fn consumed_one(&mut self) {
        self.consumed += 1;
        if self.consumed >= WINDOW / 2 {
            self.shared.send_ctrl(&Msg::Credit {
                id: self.id,
                n: self.consumed,
            });
            self.consumed = 0;
        }
    }
}

/// 新流的发送窗口（初始满格）。
pub(super) fn new_window() -> Arc<Semaphore> {
    Arc::new(Semaphore::new(WINDOW as usize))
}
