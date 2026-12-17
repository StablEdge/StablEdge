//! 管道单测夹具。每个方向一条单向 duplex（同真实子进程的 stdin、stdout 两条管道），写端一丢对端就读到
//! EOF。sidecar 端直接用同一套连接代码（奇数 id）扮演。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{duplex, AsyncWriteExt, DuplexStream};
use tokio::sync::mpsc::UnboundedReceiver;

use super::conn::{self, SessionEvent, Shared};
use super::frame::{self, Frame};
use super::handlers::PipeHandlers;
use super::lifecycle::{self, LifecycleEvent};
use super::rpc::SidecarRpc;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::flow;

const PIPE_BUF: usize = 64 * 1024;
/// 单测里等一件事的上限。
pub(crate) const WAIT: Duration = Duration::from_secs(5);

pub(crate) struct PipeEnd {
    pub shared: Arc<Shared>,
    pub events: UnboundedReceiver<SessionEvent>,
}

/// 两条单向管道：(宿主读, 宿主写, sidecar 读, sidecar 写)。
pub(super) fn wires() -> (DuplexStream, DuplexStream, DuplexStream, DuplexStream) {
    let (host_out, sidecar_in) = duplex(PIPE_BUF);
    let (sidecar_out, host_in) = duplex(PIPE_BUF);
    (host_in, host_out, sidecar_in, sidecar_out)
}

pub(super) fn sidecar_end(
    reader: DuplexStream,
    writer: DuplexStream,
    handlers: PipeHandlers,
) -> PipeEnd {
    let (shared, events) = conn::spawn(reader, writer, flow::SIDECAR_ID_PARITY, Arc::new(handlers));
    PipeEnd { shared, events }
}

/// 宿主端 + 用连接代码扮演的 sidecar 端。
pub(crate) fn pair(host: PipeHandlers, sidecar: PipeHandlers) -> (PipeEnd, PipeEnd) {
    let (host_in, host_out, sidecar_in, sidecar_out) = wires();
    let (shared, events) = conn::spawn(host_in, host_out, flow::HOST_ID_PARITY, Arc::new(host));
    (
        PipeEnd { shared, events },
        sidecar_end(sidecar_in, sidecar_out, sidecar),
    )
}

pub(crate) fn rpc(end: &PipeEnd) -> SidecarRpc {
    SidecarRpc::new(end.shared.clone(), 0)
}

/// 宿主端 + 手写帧的对端：返回 (宿主, 写给宿主的一端, 读宿主输出的一端)。
pub(super) fn raw_peer() -> (PipeEnd, DuplexStream, DuplexStream) {
    let (host_in, host_out, sidecar_in, sidecar_out) = wires();
    let (shared, events) = conn::spawn(
        host_in,
        host_out,
        flow::HOST_ID_PARITY,
        Arc::new(PipeHandlers::default()),
    );
    (PipeEnd { shared, events }, sidecar_out, sidecar_in)
}

pub(super) async fn write_msg(to: &mut DuplexStream, msg: &Msg) {
    let bytes = frame::encode_msg(msg).expect("encode");
    to.write_all(&bytes).await.expect("write frame");
}

pub(super) async fn read_msg(from: &mut DuplexStream) -> Msg {
    match tokio::time::timeout(WAIT, frame::read_frame(from)).await {
        Ok(Ok(Frame::Json(msg))) => msg,
        other => panic!("expected a json frame, got {other:?}"),
    }
}

/// 等到管道关闭，返回关的原因。
pub(super) async fn closed(end: &mut PipeEnd) -> PipeErr {
    let waiting = async {
        loop {
            match end.events.recv().await {
                Some(SessionEvent::Closed(err)) => return err,
                Some(SessionEvent::Msg(_)) => continue,
                None => panic!("event channel dropped before close"),
            }
        }
    };
    tokio::time::timeout(WAIT, waiting)
        .await
        .expect("pipe never closed")
}

/// 订阅某一代的生命周期事件。
pub(super) fn record(generation: u64) -> Arc<Mutex<Vec<LifecycleEvent>>> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    lifecycle::subscribe(Arc::new(move |event: &LifecycleEvent| {
        let mine = match event {
            LifecycleEvent::Ready { generation: g, .. }
            | LifecycleEvent::ComponentReady { generation: g, .. }
            | LifecycleEvent::Stopped { generation: g, .. } => *g == generation,
            LifecycleEvent::Restarting { .. } => false,
        };
        if mine {
            sink.lock().expect("record lock").push(event.clone());
        }
    }));
    seen
}

/// 轮询到条件成立（最多 [`WAIT`]）。
pub(super) async fn eventually(what: &str, check: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + WAIT;
    while !check() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
