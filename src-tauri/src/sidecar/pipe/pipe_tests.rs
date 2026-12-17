//! 连接层：一问一答、流与窗口、附件上传、取消、超时、对端消失、协议错误、心跳回应。
//! 两端都用同一套连接代码（sidecar 端用奇数 id），协议错误用手写帧。

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::calls::{ChannelBlob, StreamItem};
use super::handlers::{PipeHandlers, Reply};
use super::test_support::{closed, eventually, pair, raw_peer, read_msg, rpc, write_msg, WAIT};
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::{flow, methods};
use crate::ipc::sidecar_pipe_codes as codes;

const STREAM_FRAMES: u64 = flow::STREAM_WINDOW_FRAMES * 3;
const BLOB_BYTES: usize = (flow::BINARY_CHUNK_BYTES * 3 + 7) as usize;

fn sidecar_methods() -> PipeHandlers {
    let mut handlers = PipeHandlers::default();
    handlers.register("echo", |call| async move { Ok(Reply::Value(call.params)) });
    handlers.register("fail", |_| async {
        Err(PipeErr::new("BIZ_FAILED", "nope"))
    });
    handlers.register("count", |call| async move {
        for i in 0..STREAM_FRAMES {
            call.out.chunk(json!(i)).await?;
        }
        call.out.binary(b"tail").await?;
        Ok(Reply::Streamed)
    });
    handlers.register("blob.len", |mut call| async move {
        let mut blob = call.blob.take().expect("blob declared");
        let mut total = 0usize;
        let mut sum = 0u64;
        while let Some(bytes) = blob.next().await {
            total += bytes.len();
            sum += bytes.iter().map(|b| u64::from(*b)).sum::<u64>();
        }
        Ok(Reply::Value(json!({"len": total, "sum": sum})))
    });
    handlers
}

fn blob_bytes() -> Vec<u8> {
    (0..BLOB_BYTES).map(|i| (i % 251) as u8).collect()
}

#[tokio::test]
async fn unary_calls_return_values_and_errors() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar_methods());
    let rpc = rpc(&host);
    let value = rpc
        .call("echo", json!({"a": 1}), None, WAIT)
        .await
        .expect("echo");
    assert_eq!(value, json!({"a": 1}));
    let err = rpc
        .call("fail", Value::Null, None, WAIT)
        .await
        .expect_err("fail");
    assert_eq!(
        (err.code.as_str(), err.message.as_str()),
        ("BIZ_FAILED", "nope")
    );
    let err = rpc
        .call("missing", Value::Null, None, WAIT)
        .await
        .expect_err("missing");
    assert_eq!(err.code, codes::METHOD_NOT_FOUND);
}

#[tokio::test]
async fn streams_longer_than_the_window_arrive_in_order() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar_methods());
    let mut stream = rpc(&host)
        .stream("count", Value::Null, None, WAIT)
        .await
        .expect("open");
    let mut chunks = Vec::new();
    let mut binary = Vec::new();
    while let Some(item) = stream.next().await {
        match item.expect("item") {
            StreamItem::Chunk(value) => chunks.push(value.as_u64().expect("number")),
            StreamItem::Binary(bytes) => binary.extend(bytes),
            StreamItem::Done(value) => panic!("unexpected res {value}"),
        }
    }
    assert_eq!(chunks, (0..STREAM_FRAMES).collect::<Vec<_>>());
    assert_eq!(binary, b"tail");
}

#[tokio::test]
async fn request_blobs_upload_through_the_window() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar_methods());
    let bytes = blob_bytes();
    let expected =
        json!({"len": bytes.len(), "sum": bytes.iter().map(|b| u64::from(*b)).sum::<u64>()});
    let rpc = rpc(&host);
    let got = rpc
        .call(
            "blob.len",
            Value::Null,
            Some(ChannelBlob::Bytes(bytes.clone())),
            WAIT,
        )
        .await;
    assert_eq!(got.expect("bytes blob"), expected);

    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("blob.bin");
    std::fs::write(&path, &bytes).expect("write blob");
    let got = rpc
        .call("blob.len", Value::Null, Some(ChannelBlob::File(path)), WAIT)
        .await;
    assert_eq!(got.expect("file blob"), expected);
}

#[tokio::test]
async fn dropping_a_stream_cancels_the_handler() {
    let started = Arc::new(AtomicBool::new(false));
    let aborted = Arc::new(AtomicBool::new(false));
    struct OnDrop(Arc<AtomicBool>);
    impl Drop for OnDrop {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    let mut handlers = PipeHandlers::default();
    let (s, a) = (started.clone(), aborted.clone());
    handlers.register("hang", move |_| {
        let (s, guard) = (s.clone(), OnDrop(a.clone()));
        async move {
            s.store(true, Ordering::SeqCst);
            let _guard = guard;
            std::future::pending::<()>().await;
            Ok(Reply::Streamed)
        }
    });
    let (host, sidecar) = pair(PipeHandlers::default(), handlers);
    let stream = rpc(&host)
        .stream("hang", Value::Null, None, WAIT)
        .await
        .expect("open");
    eventually("handler start", || started.load(Ordering::SeqCst)).await;
    drop(stream);
    eventually("handler abort", || aborted.load(Ordering::SeqCst)).await;
    eventually("slot cleanup", || {
        super::conn::lock(&sidecar.shared.incoming).is_empty()
    })
    .await;
}

#[tokio::test]
async fn deadline_cuts_a_slow_call_on_both_ends() {
    let finished = Arc::new(AtomicUsize::new(0));
    let mut handlers = PipeHandlers::default();
    let done = finished.clone();
    handlers.register("slow", move |_| {
        let done = done.clone();
        async move {
            tokio::time::sleep(WAIT * 2).await;
            done.fetch_add(1, Ordering::SeqCst);
            Ok(Reply::Value(Value::Null))
        }
    });
    let (host, sidecar) = pair(PipeHandlers::default(), handlers);
    let err = rpc(&host)
        .call("slow", Value::Null, None, Duration::from_millis(50))
        .await
        .expect_err("timeout");
    assert_eq!(err.code, codes::TIMEOUT);
    eventually("sidecar side gives up", || {
        super::conn::lock(&sidecar.shared.incoming).is_empty()
    })
    .await;
    assert_eq!(finished.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn idle_streams_time_out() {
    let mut handlers = PipeHandlers::default();
    handlers.register("quiet", |_| async {
        std::future::pending::<()>().await;
        Ok(Reply::Streamed)
    });
    let (host, _sidecar) = pair(PipeHandlers::default(), handlers);
    let rpc = rpc(&host);
    let mut stream = rpc
        .stream("quiet", Value::Null, None, Duration::from_millis(50))
        .await
        .expect("open");
    let err = stream.next().await.expect("item").expect_err("idle");
    assert_eq!(err.code, codes::TIMEOUT);
    assert!(stream.next().await.is_none());
}

#[tokio::test]
async fn sidecar_calls_host_handlers_too() {
    let mut host_methods = PipeHandlers::default();
    host_methods.register(
        "host.echo",
        |call| async move { Ok(Reply::Value(call.params)) },
    );
    let (_host, sidecar) = pair(host_methods, PipeHandlers::default());
    let sidecar_rpc = super::rpc::SidecarRpc::new(sidecar.shared.clone(), 0);
    let got = sidecar_rpc
        .call("host.echo", json!([1, 2]), None, WAIT)
        .await
        .expect("call");
    assert_eq!(got, json!([1, 2]));
}

#[tokio::test]
async fn peer_gone_fails_pending_calls_and_new_ones() {
    let mut handlers = PipeHandlers::default();
    handlers.register("hang", |_| async {
        std::future::pending::<()>().await;
        Ok(Reply::Streamed)
    });
    let (mut host, sidecar) = pair(PipeHandlers::default(), handlers);
    let rpc = rpc(&host);
    let pending = tokio::spawn({
        let rpc = rpc.clone();
        async move { rpc.call("hang", Value::Null, None, WAIT).await }
    });
    eventually("request reaches sidecar", || {
        !super::conn::lock(&sidecar.shared.incoming).is_empty()
    })
    .await;
    sidecar
        .shared
        .close(PipeErr::new(codes::PEER_GONE, "sidecar exited"));
    assert_eq!(closed(&mut host).await.code, codes::PEER_GONE);
    let err = pending.await.expect("join").expect_err("gone");
    assert_eq!(err.code, codes::PEER_GONE);
    let err = rpc
        .call("echo", Value::Null, None, WAIT)
        .await
        .expect_err("gone");
    assert_eq!(err.code, codes::PEER_GONE);
    assert!(err.message.contains("generation 0"), "{}", err.message);
}

#[tokio::test]
async fn ping_gets_pong_and_garbage_closes_the_pipe() {
    let (mut host, mut to_host, mut from_host) = raw_peer();
    write_msg(&mut to_host, &Msg::note(methods::PING, Value::Null)).await;
    assert_eq!(
        read_msg(&mut from_host).await,
        Msg::note(methods::PONG, Value::Null)
    );
    // 偶数 id 是宿主发起的，对端却来取消它：id 归属错，按协议错误断开。
    write_msg(&mut to_host, &Msg::Cancel { id: 4 }).await;
    assert_eq!(closed(&mut host).await.code, codes::PROTOCOL_ERROR);
}

#[tokio::test]
async fn credit_beyond_the_window_is_a_protocol_error() {
    let (mut host, mut to_host, mut from_host) = raw_peer();
    let rpc = rpc(&host);
    let _stream = rpc
        .stream("x", Value::Null, Some(ChannelBlob::Bytes(vec![1])), WAIT)
        .await
        .expect("open");
    let Msg::Req { id, .. } = read_msg(&mut from_host).await else {
        panic!("expected req");
    };
    write_msg(
        &mut to_host,
        &Msg::Credit {
            id,
            n: u32::try_from(flow::STREAM_WINDOW_FRAMES).expect("u32"),
        },
    )
    .await;
    assert_eq!(closed(&mut host).await.code, codes::PROTOCOL_ERROR);
}
