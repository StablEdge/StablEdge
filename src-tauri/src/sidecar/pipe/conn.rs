//! 一条管道连接，两端对称（对齐稿 v0.1 §1.3～§1.6）：宿主用偶数 id，sidecar 用奇数 id。
//!
//! - 一个读任务：读帧、按 id 奇偶分流。自己发起的调用（`calls`）收 `res`/`chunk`/`end`/二进制；
//!   对端发起的调用（`incoming`）收附件二进制、`end`、`cancel`；`credit` 按 id 归属加到对应窗口。
//! - 一个写任务：控制帧（`res`、`cancel`、`credit`、`note`）走无界优先队列，数据帧（`req`、`chunk`、
//!   二进制、`end`）走有界队列，满了生产方等待、不丢帧。
//! - 任何协议错误、读写失败、对端关管道：[`Shared::close`] 一次，在途调用全部回同一个错误，
//!   对端发起的处理任务全部中止，会话收到 [`SessionEvent::Closed`]。
//! - `ping` 在这一层直接回 `pong`；其余 `note`、`hello`、`ready` 交给会话层。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, watch, Semaphore};
use tokio::task::AbortHandle;

use super::dispatch::dispatch;
use super::frame::{self, FrameError};
use super::handlers::PipeHandlers;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::flow;
use crate::ipc::sidecar_pipe_codes as codes;

/// 每个流的窗口（帧数）。
pub(super) const WINDOW: u32 = flow::STREAM_WINDOW_FRAMES as u32;
const WRITE_QUEUE: usize = flow::WRITE_QUEUE_FRAMES as usize;
/// id 奇偶分两路，每端每次 +2。
const ID_STEP: u64 = 2;

/// 自己发起的一次调用收到的东西。
pub(super) enum CallEvent {
    Chunk(Value),
    Binary(Vec<u8>),
    End,
    Res(Result<Value, PipeErr>),
}

pub(super) struct CallSlot {
    pub tx: mpsc::UnboundedSender<CallEvent>,
    pub next_seq: u32,
    /// 附件上传的发送窗口，对端回 `credit` 时加。
    pub upload_credit: Arc<Semaphore>,
}

pub(super) struct IncomingSlot {
    pub task: Option<AbortHandle>,
    pub blob_tx: Option<mpsc::UnboundedSender<Vec<u8>>>,
    pub blob_seq: u32,
    /// 回包流的发送窗口。
    pub reply_credit: Arc<Semaphore>,
}

/// 交给会话层的事件。
#[derive(Debug)]
pub(crate) enum SessionEvent {
    Msg(Msg),
    Closed(PipeErr),
}

pub(crate) struct Shared {
    parity: u64,
    next_id: AtomicU64,
    ctrl_tx: mpsc::UnboundedSender<Vec<u8>>,
    data_tx: mpsc::Sender<Vec<u8>>,
    pub(super) calls: Mutex<HashMap<u64, CallSlot>>,
    pub(super) incoming: Mutex<HashMap<u64, IncomingSlot>>,
    closed: Mutex<Option<PipeErr>>,
    closed_tx: watch::Sender<bool>,
    pub(super) events: mpsc::UnboundedSender<SessionEvent>,
    pub(super) handlers: Arc<PipeHandlers>,
}

/// 锁中毒时照常取内容：临界区里只做表的增删，不会留下半改的状态。
pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 起读写两个任务。`parity` 是本端 id 的奇偶（`flow::HOST_ID_PARITY` / `SIDECAR_ID_PARITY`）。
pub(crate) fn spawn<R, W>(
    reader: R,
    writer: W,
    parity: u64,
    handlers: Arc<PipeHandlers>,
) -> (Arc<Shared>, mpsc::UnboundedReceiver<SessionEvent>)
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (ctrl_tx, ctrl_rx) = mpsc::unbounded_channel();
    let (data_tx, data_rx) = mpsc::channel(WRITE_QUEUE);
    let (events, events_rx) = mpsc::unbounded_channel();
    let (closed_tx, _) = watch::channel(false);
    let shared = Arc::new(Shared {
        parity,
        next_id: AtomicU64::new(parity),
        ctrl_tx,
        data_tx,
        calls: Mutex::default(),
        incoming: Mutex::default(),
        closed: Mutex::default(),
        closed_tx,
        events,
        handlers,
    });
    tokio::spawn(write_loop(writer, ctrl_rx, data_rx, shared.clone()));
    tokio::spawn(read_loop(reader, shared.clone()));
    (shared, events_rx)
}

impl Shared {
    pub(super) fn is_mine(&self, id: u64) -> bool {
        id % ID_STEP == self.parity
    }

    pub(super) fn next_id(&self) -> u64 {
        self.next_id.fetch_add(ID_STEP, Ordering::Relaxed)
    }

    pub(crate) fn closed_error(&self) -> Option<PipeErr> {
        lock(&self.closed).clone()
    }

    /// 管道已关时给调用方的错误（关的原因）；还没关就是对端不在了。
    pub(super) fn gone(&self) -> PipeErr {
        self.closed_error()
            .unwrap_or_else(|| PipeErr::new(codes::PEER_GONE, "pipe closed"))
    }

    /// 控制帧：插队发送，不等数据队列。
    pub(super) fn send_ctrl(&self, msg: &Msg) {
        match frame::encode_msg(msg) {
            Ok(bytes) => {
                let _ = self.ctrl_tx.send(bytes);
            }
            Err(e) => tracing::error!(error = %e, "sidecar pipe: control frame dropped"),
        }
    }

    /// 数据帧：有界队列，满了等待。
    pub(super) async fn send_data(&self, bytes: Vec<u8>) -> Result<(), PipeErr> {
        self.data_tx.send(bytes).await.map_err(|_| self.gone())
    }

    pub(super) async fn send_msg(&self, msg: &Msg) -> Result<(), PipeErr> {
        self.send_data(frame::encode_msg(msg)?).await
    }

    /// 关管道，只生效一次：在途调用全部回 `err`，对端发起的任务全部中止。
    pub(crate) fn close(&self, err: PipeErr) {
        {
            let mut closed = lock(&self.closed);
            if closed.is_some() {
                return;
            }
            *closed = Some(err.clone());
        }
        let calls: Vec<_> = lock(&self.calls).drain().collect();
        for (_, slot) in calls {
            slot.upload_credit.close();
            let _ = slot.tx.send(CallEvent::Res(Err(err.clone())));
        }
        let incoming: Vec<_> = lock(&self.incoming).drain().collect();
        for (_, slot) in incoming {
            slot.reply_credit.close();
            if let Some(task) = slot.task {
                task.abort();
            }
        }
        let _ = self.closed_tx.send(true);
        let _ = self.events.send(SessionEvent::Closed(err));
    }
}

async fn write_loop<W: AsyncWrite + Unpin>(
    mut writer: W,
    mut ctrl: mpsc::UnboundedReceiver<Vec<u8>>,
    mut data: mpsc::Receiver<Vec<u8>>,
    shared: Arc<Shared>,
) {
    let mut closed = shared.closed_tx.subscribe();
    loop {
        if *closed.borrow_and_update() {
            break;
        }
        let bytes = tokio::select! {
            biased;
            _ = closed.changed() => continue,
            Some(bytes) = ctrl.recv() => bytes,
            Some(bytes) = data.recv() => bytes,
        };
        let written = async {
            writer.write_all(&bytes).await?;
            writer.flush().await
        };
        if let Err(e) = written.await {
            shared.close(PipeErr::new(
                codes::PEER_GONE,
                format!("pipe write failed: {e}"),
            ));
            break;
        }
    }
}

async fn read_loop<R: AsyncRead + Unpin>(mut reader: R, shared: Arc<Shared>) {
    let mut closed = shared.closed_tx.subscribe();
    let err = loop {
        // 本端先关（心跳超时、宿主停 sidecar）时不再等对端：读到半帧也无所谓，管道已作废。
        let read = tokio::select! {
            read = frame::read_frame(&mut reader) => read,
            _ = closed.wait_for(|closed| *closed) => return,
        };
        let routed = match read {
            Ok(frame) => dispatch(&shared, frame),
            Err(FrameError::Eof) => break PipeErr::new(codes::PEER_GONE, "pipe closed by peer"),
            Err(FrameError::Io(e)) => {
                break PipeErr::new(codes::PEER_GONE, format!("pipe read failed: {e}"))
            }
            Err(FrameError::Protocol(message)) => break PipeErr::protocol(message),
        };
        if let Err(e) = routed {
            break e;
        }
    };
    if err.code == codes::PROTOCOL_ERROR {
        tracing::error!(error = %err, "sidecar pipe: protocol error, closing");
    }
    shared.close(err);
}
