//! 跨进程冒烟（默认 ignore）：spawn `python -m app.ipc.pipe.smoke`，走真实匿名管道。
//!
//! 跑法：设 `SIDECAR_PIPE_SMOKE_PYTHON` 为 sidecar 的 Python 解释器，然后
//! `cargo test --lib sidecar::pipe::smoke_tests -- --ignored`。工作目录取 `src-tauri/../python`。

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::calls::{ChannelBlob, StreamItem};
use super::handlers::PipeHandlers;
use super::session::{open, SessionConfig};
use crate::ipc::sidecar_pipe::flow;

const PYTHON_ENV: &str = "SIDECAR_PIPE_SMOKE_PYTHON";
const CALL_TIMEOUT: Duration = Duration::from_secs(10);
const STREAM_CHUNKS: u64 = flow::STREAM_WINDOW_FRAMES * 4;
const BYTE_VALUES: usize = 256;

#[tokio::test]
#[ignore = "needs a Python interpreter; set SIDECAR_PIPE_SMOKE_PYTHON"]
async fn real_python_sidecar_over_stdio() {
    let python = std::env::var(PYTHON_ENV).expect("set SIDECAR_PIPE_SMOKE_PYTHON");
    let cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../python");
    let mut child = tokio::process::Command::new(python)
        .args(["-m", "app.ipc.pipe.smoke"])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn python");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let config = SessionConfig::new(900, Arc::new(PipeHandlers::default()));
    let opened = open(stdout, stdin, config).await.expect("handshake");
    assert_eq!(opened.hello.sidecar_version, "smoke");
    assert_eq!(
        opened.components["smoke"],
        json!({"ok": true, "version": "smoke"})
    );
    let rpc = opened.rpc;

    // echo 里有 print：stdout 已经让给 stderr，不会打乱帧。
    let echoed = rpc
        .call("echo", json!({"a": "你好"}), None, CALL_TIMEOUT)
        .await;
    assert_eq!(echoed.expect("echo"), json!({"a": "你好"}));

    let mut stream = rpc
        .stream("count", json!({"n": STREAM_CHUNKS}), None, CALL_TIMEOUT)
        .await
        .expect("open stream");
    let (mut chunks, mut bytes) = (0u64, Vec::new());
    while let Some(item) = stream.next().await {
        match item.expect("stream item") {
            StreamItem::Chunk(value) => {
                assert_eq!(value["i"], json!(chunks));
                chunks += 1;
            }
            StreamItem::Binary(data) => bytes.extend(data),
            StreamItem::Done(value) => panic!("unexpected res {value}"),
        }
    }
    assert_eq!(chunks, STREAM_CHUNKS);
    assert_eq!(bytes.len(), BYTE_VALUES);

    let blob = vec![7u8; (flow::BINARY_CHUNK_BYTES * 2 + 3) as usize];
    let expected = blob.len();
    let got = rpc
        .call(
            "blob.len",
            json!({}),
            Some(ChannelBlob::Bytes(blob)),
            CALL_TIMEOUT,
        )
        .await
        .expect("blob");
    assert_eq!(got, json!({"len": expected}));

    // 宿主关管道：sidecar 读到 EOF 自行退出。
    rpc.shutdown("smoke done");
    let status = tokio::time::timeout(CALL_TIMEOUT, child.wait()).await;
    assert!(status
        .expect("python exits on eof")
        .expect("wait")
        .success());
}
