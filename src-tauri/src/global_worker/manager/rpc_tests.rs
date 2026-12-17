//! rpc 读帧处的单测：原有的宿主应答压缩用例，外加 `worker.progress` 通知帧的接线。
//!
//! 进程用内存流代替真实 Worker：`stdin` 是 sink，`stdout` 是预置帧的游标，
//! `exchange_inner` 照样走「写请求 → 逐行读 → 分发」的真实分支，只是不起子进程。
//! 带 host_context 的转发路径在 `plugin_worker/progress_tests.rs` 里直接测 `on_notification`。

use super::*;
use crate::plugin::process::{PluginStdin, PluginStdout};
use crate::plugin_worker::progress::PROGRESS_INTERVAL;

const CALL_ID: &str = "call-1";

#[test]
fn oversized_host_response_becomes_compact_call_error() {
    let response = json!({
        "jsonrpc": JSONRPC_VERSION,
        "id": "worker-call",
        "result": "x".repeat(MAX_FRAME_BYTES)
    });
    let encoded = encode_host_response(&response, "worker-call").expect("encoded");
    assert!(encoded.len() < 1024);
    let value: Value = serde_json::from_slice(&encoded).expect("json");
    assert_eq!(
        value["error"]["code"],
        crate::plugin::generated_worker_protocol::errors::WORKER_PAYLOAD_TOO_LARGE
    );
}

fn frame(value: Value) -> Vec<u8> {
    let mut bytes = serde_json::to_vec(&value).expect("frame json");
    bytes.push(b'\n');
    bytes
}

/// 预置 Worker 会发回来的帧；控制器是立即退出的测试二进制（同 `invoke_running` 的做法）。
fn fake_process(frames: Vec<Vec<u8>>) -> WorkerProcess {
    let child = tokio::process::Command::new(std::env::current_exe().expect("test binary"))
        .arg("--list")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("idle child");
    let stdin: PluginStdin = Box::pin(tokio::io::sink());
    let stdout: PluginStdout = Box::pin(std::io::Cursor::new(frames.concat()));
    WorkerProcess {
        controller: super::super::process::WorkerController::Plain(child),
        stdin,
        stdout: tokio::io::BufReader::new(stdout),
        initialized: true,
        declared_methods: Default::default(),
        handshake_token: String::new(),
        stderr_tail: Default::default(),
        crash_recorded: false,
    }
}

fn response_frame() -> Vec<u8> {
    frame(json!({"jsonrpc": JSONRPC_VERSION, "id": CALL_ID, "result": {"output": 1}}))
}

async fn run_exchange(frames: Vec<Vec<u8>>) -> Result<Value, String> {
    let mut process = fake_process(frames);
    let body = serde_json::to_vec(&json!({
        "jsonrpc": JSONRPC_VERSION,
        "id": CALL_ID,
        "method": "worker.invoke",
        "params": {},
    }))
    .expect("request json");
    exchange_inner(&mut process, CALL_ID, &body, None)
        .await
        .expect("no transport error")
}

fn progress_frame(params: Value) -> Vec<u8> {
    frame(json!({"jsonrpc": JSONRPC_VERSION, "method": WORKER_PROGRESS, "params": params}))
}

#[tokio::test]
async fn valid_progress_notification_does_not_disturb_the_response() {
    let result = run_exchange(vec![
        progress_frame(json!({"request_id": CALL_ID, "progress": 0.5, "message": "half"})),
        response_frame(),
    ])
    .await;
    assert_eq!(result, Ok(json!({"output": 1})));
}

#[tokio::test]
async fn invalid_and_unrelated_notifications_are_skipped_without_failing_the_call() {
    // 超过登记册 65536、但低于传输层 32 MiB 上限：走进度校验，不触发 FRAME_TOO_LARGE。
    let oversized = "x".repeat(70_000);
    let result = run_exchange(vec![
        // request_id 不匹配、integer 型 id、progress 越界、message 超长、多余字段。
        progress_frame(json!({"request_id": "other", "progress": 0.5})),
        progress_frame(json!({"request_id": 7, "progress": 0.5})),
        progress_frame(json!({"request_id": CALL_ID, "progress": 1.5})),
        progress_frame(
            json!({"request_id": CALL_ID, "progress": 0.5, "message": "x".repeat(1025)}),
        ),
        progress_frame(json!({"request_id": CALL_ID, "progress": 0.5, "extra": 1})),
        // 超过登记册 65536 上限的整帧：只丢这一帧，不换 TRANSPORT 错误。
        progress_frame(json!({"request_id": CALL_ID, "progress": 0.5, "message": oversized})),
        // 其它 method 的通知帧保持现状：丢弃。
        frame(json!({"jsonrpc": JSONRPC_VERSION, "method": "worker.log", "params": {}})),
        response_frame(),
    ])
    .await;
    assert_eq!(result, Ok(json!({"output": 1})));
}

#[test]
fn progress_interval_is_one_hundred_milliseconds() {
    assert_eq!(PROGRESS_INTERVAL, Duration::from_millis(100));
}
