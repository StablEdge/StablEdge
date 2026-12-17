//! 对端发起的调用：每个请求一个任务，查 [`PipeHandlers`]，按 `deadline_ms` 设超时；`cancel` 中止任务
//! 并回 `PIPE_CANCELLED`。附件二进制经 [`BlobRx`] 交给处理函数，消费时回 `credit`。
//!
//! [`PipeHandlers`]: super::handlers::PipeHandlers

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use super::conn::{lock, IncomingSlot, Shared};
use super::dispatch::{check_seq, Piece};
use super::flow::{new_window, CreditBack, StreamOut};
use super::handlers::{HostCall, Reply};
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe_codes as codes;

pub(super) struct Request {
    pub id: u64,
    pub method: String,
    pub params: Value,
    pub meta: Option<Value>,
    pub deadline_ms: Option<u64>,
    pub blob: bool,
}

/// 请求附带的二进制，按块读；对端发完 `end` 后返回 `None`。
pub(crate) struct BlobRx {
    rx: mpsc::UnboundedReceiver<Vec<u8>>,
    credit: CreditBack,
}

impl BlobRx {
    pub(crate) async fn next(&mut self) -> Option<Vec<u8>> {
        let bytes = self.rx.recv().await?;
        self.credit.consumed_one();
        Some(bytes)
    }
}

pub(super) fn start(shared: &Arc<Shared>, request: Request) {
    let Request {
        id,
        method,
        params,
        meta,
        deadline_ms,
        blob,
    } = request;
    let window = new_window();
    let (blob_tx, blob_rx) = if blob {
        let (tx, rx) = mpsc::unbounded_channel();
        let credit = CreditBack::new(shared.clone(), id);
        (Some(tx), Some(BlobRx { rx, credit }))
    } else {
        (None, None)
    };
    // 先登记再起任务：紧跟在 `req` 后面的附件帧、`cancel` 要能找到它。
    let slot = IncomingSlot {
        task: None,
        blob_tx,
        blob_seq: 0,
        reply_credit: window.clone(),
    };
    lock(&shared.incoming).insert(id, slot);
    let deadline = deadline_ms.map(Duration::from_millis);
    let out = StreamOut::new(shared.clone(), id, window);
    let call = HostCall {
        method,
        params,
        meta,
        deadline,
        blob: blob_rx,
        out: out.clone(),
    };
    let task = tokio::spawn(run(shared.clone(), id, call, out));
    match lock(&shared.incoming).get_mut(&id) {
        Some(slot) => slot.task = Some(task.abort_handle()),
        // 管道已关或已被取消：起来的任务一并中止。
        None => task.abort(),
    }
}

async fn run(shared: Arc<Shared>, id: u64, call: HostCall, out: StreamOut) {
    let handler = shared.handlers.get(&call.method);
    let method = call.method.clone();
    let deadline = call.deadline;
    let result = match handler {
        None => Err(PipeErr::new(
            codes::METHOD_NOT_FOUND,
            format!("no pipe handler for {method}"),
        )),
        Some(handler) => match deadline {
            Some(limit) => tokio::time::timeout(limit, handler(call))
                .await
                .unwrap_or_else(|_| {
                    Err(PipeErr::new(codes::TIMEOUT, format!("{method} timed out")))
                }),
            None => handler(call).await,
        },
    };
    // 已被取消（已回过 `res`）或管道已关：不再回包。
    if lock(&shared.incoming).remove(&id).is_none() {
        return;
    }
    let streamed = out.sent() > 0;
    let sent = match result {
        Ok(Reply::Streamed) => out.end().await,
        Ok(Reply::Value(value)) => finish(&shared, streamed, Msg::res(id, Ok(value))).await,
        Err(err) => finish(&shared, streamed, Msg::res(id, Err(err))).await,
    };
    if let Err(e) = sent {
        tracing::warn!(id, method = %method, error = %e, "sidecar pipe: reply not sent");
    }
}

/// 已经发过流帧的，收尾的 `res` 走数据队列排在它们后面；没发过的走控制队列。
async fn finish(shared: &Shared, streamed: bool, msg: Msg) -> Result<(), PipeErr> {
    if streamed {
        return shared.send_msg(&msg).await;
    }
    shared.send_ctrl(&msg);
    Ok(())
}

pub(super) fn cancel(shared: &Shared, id: u64) {
    let Some(slot) = lock(&shared.incoming).remove(&id) else {
        return;
    };
    slot.reply_credit.close();
    if let Some(task) = slot.task {
        task.abort();
    }
    let err = PipeErr::new(codes::CANCELLED, "cancelled by caller");
    shared.send_ctrl(&Msg::res(id, Err(err)));
}

/// 对端请求的附件：只收二进制和 `end`。
pub(super) fn route_blob(shared: &Shared, id: u64, seq: u32, piece: Piece) -> Result<(), PipeErr> {
    let mut incoming = lock(&shared.incoming);
    let Some(slot) = incoming.get_mut(&id) else {
        return Ok(());
    };
    check_seq(id, &mut slot.blob_seq, seq)?;
    match piece {
        Piece::Binary(bytes) => {
            let Some(tx) = &slot.blob_tx else {
                return Err(PipeErr::protocol(format!(
                    "request {id} sent a blob it did not declare"
                )));
            };
            let _ = tx.send(bytes);
        }
        Piece::End => slot.blob_tx = None,
        Piece::Chunk(_) => {
            return Err(PipeErr::protocol(format!(
                "request {id}: json chunk in a request blob"
            )))
        }
    }
    Ok(())
}
