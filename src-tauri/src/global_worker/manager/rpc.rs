use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::time::{timeout, Duration};
use uuid::Uuid;

use crate::global_worker::codes::{
    ERROR_DETAIL_SEPARATOR, PLUGIN_WORKER_EXITED, PLUGIN_WORKER_FRAME_TOO_LARGE,
    PLUGIN_WORKER_HANDSHAKE_INVALID, PLUGIN_WORKER_INVALID_REQUEST, PLUGIN_WORKER_INVALID_RESPONSE,
    PLUGIN_WORKER_IO, PLUGIN_WORKER_REMOTE_ERROR, PLUGIN_WORKER_RESPONSE_MISMATCH,
    PLUGIN_WORKER_TIMEOUT,
};
use crate::plugin::generated_worker_protocol::notifications::WORKER_PROGRESS;
use crate::plugin_worker::token::WorkerTokenBroker;
use crate::plugin_worker::types::WorkerCaller;

use super::host_calls::dispatch_host_request;
use super::process::WorkerProcess;
use super::GlobalWorkerManager;

const MAX_FRAME_BYTES: usize = crate::plugin::generated_worker_protocol::MAX_FRAME_BYTES;
pub(super) const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const JSONRPC_VERSION: &str = "2.0";
const WORKER_PROTOCOL_VERSION: &str = "2.0";
const METHOD_INITIALIZE: &str = "worker.initialize";

/// 传输层错误：管道已断、Worker 退出、帧不可解析。进程此后不可再用，
/// 必须回收让下一次调用重拉；否则会一直往死管道里写（`os error 232`）。
#[derive(Debug)]
struct TransportError(String);

fn io_error(error: std::io::Error) -> TransportError {
    TransportError(format!("{PLUGIN_WORKER_IO}{ERROR_DETAIL_SEPARATOR}{error}"))
}

pub(super) fn with_detail(code: &str, detail: &str) -> String {
    if detail.is_empty() {
        code.to_owned()
    } else {
        format!("{code}{ERROR_DETAIL_SEPARATOR}{detail}")
    }
}

/// 一次请求的结局：正常应答、Worker 业务错误、或需要回收进程的传输层错误。
enum Outcome {
    Response(Result<Value, String>),
    Transport(TransportError),
}

async fn write_frame(process: &mut WorkerProcess, body: &[u8]) -> Result<(), TransportError> {
    if body.len() > MAX_FRAME_BYTES {
        return Err(TransportError(PLUGIN_WORKER_FRAME_TOO_LARGE.to_owned()));
    }
    process.stdin.write_all(body).await.map_err(io_error)?;
    process.stdin.write_all(b"\n").await.map_err(io_error)?;
    process.stdin.flush().await.map_err(io_error)
}

#[derive(Serialize)]
struct JsonRpcRequest<'a> {
    jsonrpc: &'static str,
    id: &'a str,
    method: &'a str,
    params: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JsonRpcResponse {
    jsonrpc: String,
    id: String,
    result: Option<Value>,
    error: Option<JsonRpcError>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JsonRpcError {
    code: i64,
    message: String,
    #[serde(default)]
    data: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WorkerHostRequest {
    pub(super) jsonrpc: String,
    pub(super) id: Option<String>,
    pub(super) method: String,
    #[serde(default)]
    pub(super) params: Value,
}

pub(super) async fn request(
    process: &mut WorkerProcess,
    method: &str,
    params: Value,
    timeout_ms: u64,
    host_context: Option<(
        &WorkerTokenBroker,
        &WorkerCaller,
        &GlobalWorkerManager,
        bool,
    )>,
) -> Result<Value, String> {
    let id = Uuid::new_v4().to_string();
    let body = serde_json::to_vec(&JsonRpcRequest {
        jsonrpc: JSONRPC_VERSION,
        id: &id,
        method,
        params,
    })
    .map_err(|error| error.to_string())?;
    if body.len() > MAX_FRAME_BYTES {
        return Err(PLUGIN_WORKER_FRAME_TOO_LARGE.to_owned());
    }
    let operation = exchange(process, &id, &body, host_context);
    // 超时不回收进程：Worker 可能只是慢，迟到的应答会被下一次请求按 id 跳过。
    let Ok(outcome) = timeout(Duration::from_millis(timeout_ms), operation).await else {
        return Err(PLUGIN_WORKER_TIMEOUT.to_owned());
    };
    match outcome {
        Outcome::Response(result) => result,
        Outcome::Transport(TransportError(error)) => {
            process.terminate().await;
            Err(error)
        }
    }
}

async fn exchange(
    process: &mut WorkerProcess,
    id: &str,
    body: &[u8],
    host_context: Option<(
        &WorkerTokenBroker,
        &WorkerCaller,
        &GlobalWorkerManager,
        bool,
    )>,
) -> Outcome {
    match exchange_inner(process, id, body, host_context).await {
        Ok(result) => Outcome::Response(result),
        Err(error) => Outcome::Transport(error),
    }
}

async fn exchange_inner(
    process: &mut WorkerProcess,
    id: &str,
    body: &[u8],
    host_context: Option<(
        &WorkerTokenBroker,
        &WorkerCaller,
        &GlobalWorkerManager,
        bool,
    )>,
) -> Result<Result<Value, String>, TransportError> {
    write_frame(process, body).await?;
    loop {
        let mut line = Vec::new();
        process
            .stdout
            .read_until(b'\n', &mut line)
            .await
            .map_err(io_error)?;
        if line.is_empty() {
            // EOF：进程已经关闭 stdout。把它自己的 stderr 尾部带回去，作者
            // 才能看到真正的崩溃原因，而不是一句“管道正在被关闭”。
            return Err(TransportError(with_detail(
                PLUGIN_WORKER_EXITED,
                &process.stderr_tail.snapshot(),
            )));
        }
        if line.len() > MAX_FRAME_BYTES {
            // `read_until` found the newline, so framing is still synchronized. Fail only this
            // invocation; killing the process here would incorrectly spend its crash budget.
            return Ok(Err(PLUGIN_WORKER_FRAME_TOO_LARGE.to_owned()));
        }
        let value: Value = serde_json::from_slice(&line)
            .map_err(|_| TransportError(PLUGIN_WORKER_INVALID_RESPONSE.to_owned()))?;
        if value.get("method").is_some() {
            if value.get("method").and_then(Value::as_str) == Some(WORKER_PROGRESS) {
                // 进度通知：校验 / 限频 / 路由全在 progress 模块，失败只丢弃，不影响本次调用。
                crate::plugin_worker::progress::on_notification(
                    &line,
                    &value,
                    id,
                    host_context.map(|(_, caller, _, allow_service)| (caller, allow_service)),
                );
                continue;
            }
            let inbound: WorkerHostRequest = serde_json::from_value(value)
                .map_err(|_| TransportError(PLUGIN_WORKER_INVALID_REQUEST.to_owned()))?;
            if inbound.jsonrpc != JSONRPC_VERSION {
                return Err(TransportError(PLUGIN_WORKER_INVALID_REQUEST.to_owned()));
            }
            if let Some(inbound_id) = inbound.id.as_deref() {
                let response = match dispatch_host_request(host_context, &inbound).await {
                    Ok(result) => {
                        json!({"jsonrpc":JSONRPC_VERSION,"id":inbound_id,"result":result})
                    }
                    Err(error) => json!({
                        "jsonrpc":JSONRPC_VERSION,
                        "id":inbound_id,
                        "error":{"code":-32010,"message":error}
                    }),
                };
                let encoded = encode_host_response(&response, inbound_id)?;
                write_frame(process, &encoded).await?;
            }
            continue;
        }
        let response: JsonRpcResponse = serde_json::from_value(value)
            .map_err(|_| TransportError(PLUGIN_WORKER_INVALID_RESPONSE.to_owned()))?;
        if response.jsonrpc != JSONRPC_VERSION {
            return Err(TransportError(PLUGIN_WORKER_RESPONSE_MISMATCH.to_owned()));
        }
        if response.id != id {
            // 上一次请求超时/取消后迟到的应答。协议是严格串行的，丢弃即可；
            // 以前这里直接报 RESPONSE_MISMATCH，一次超时就让 Worker 永久失联。
            tracing::debug!(
                stale_id = %response.id,
                "discarding stale worker response"
            );
            continue;
        }
        return Ok(match (response.result, response.error) {
            (Some(result), None) => Ok(result),
            (None, Some(error)) => Err(format!(
                "{PLUGIN_WORKER_REMOTE_ERROR}{ERROR_DETAIL_SEPARATOR}{}{ERROR_DETAIL_SEPARATOR}{}{ERROR_DETAIL_SEPARATOR}{}",
                error.code,
                error.message,
                error
                    .data
                    .map_or_else(String::new, |value| value.to_string())
            )),
            _ => Err(PLUGIN_WORKER_INVALID_RESPONSE.to_owned()),
        });
    }
}

fn encode_host_response(response: &Value, id: &str) -> Result<Vec<u8>, TransportError> {
    let encoded =
        serde_json::to_vec(response).map_err(|error| TransportError(error.to_string()))?;
    if encoded.len() <= MAX_FRAME_BYTES {
        return Ok(encoded);
    }
    serde_json::to_vec(&json!({
        "jsonrpc": JSONRPC_VERSION,
        "id": id,
        "error": {
            "code": crate::plugin::generated_worker_protocol::errors::WORKER_PAYLOAD_TOO_LARGE,
            "message": "Host response exceeded the Worker frame limit"
        }
    }))
    .map_err(|error| TransportError(error.to_string()))
}

/// 未握手的进程先做 `worker.initialize`；握手失败即回收进程。
/// 不回收的话 `initialized` 永远为 false，每次调用都重发 initialize，
/// 而模板 Worker 对重复 initialize 直接拒绝，等于永久失败。
pub(super) async fn ensure_initialized(
    process: &mut WorkerProcess,
    plugin_id: &str,
    plugin_version: &str,
    worker_id: &str,
) -> Result<(), String> {
    if process.initialized {
        return Ok(());
    }
    let token = process.handshake_token.clone();
    let handshake = request(
        process,
        METHOD_INITIALIZE,
        json!({
            "protocol_version": WORKER_PROTOCOL_VERSION,
            "bootstrap_token": token,
            "plugin_id": plugin_id,
            "plugin_version": plugin_version,
            "worker_id": worker_id,
            "available_services": [],
        }),
        DEFAULT_TIMEOUT_MS,
        None,
    )
    .await?;
    match validate_handshake(&handshake, plugin_id, worker_id) {
        Ok(methods) => {
            process.declared_methods = methods;
            process.initialized = true;
            Ok(())
        }
        Err(error) => {
            process.terminate().await;
            Err(error)
        }
    }
}

pub(super) fn validate_handshake(
    result: &Value,
    plugin_id: &str,
    worker_id: &str,
) -> Result<HashSet<String>, String> {
    // 每个分支单独给出缺失字段：作者手写 Worker 最常漏的是 `features`，
    // 只回一个裸码的话他们只能对着模板逐字段猜。
    let field = if result.get("protocol_version").and_then(Value::as_str)
        != Some(WORKER_PROTOCOL_VERSION)
    {
        Some("protocol_version")
    } else if result.get("plugin_id").and_then(Value::as_str) != Some(plugin_id) {
        Some("plugin_id")
    } else if result.get("worker_id").and_then(Value::as_str) != Some(worker_id) {
        Some("worker_id")
    } else if !result.get("features").is_some_and(Value::is_array) {
        Some("features")
    } else {
        None
    };
    if let Some(field) = field {
        return Err(with_detail(PLUGIN_WORKER_HANDSHAKE_INVALID, field));
    }
    result
        .get("methods")
        .and_then(Value::as_array)
        .ok_or_else(|| with_detail(PLUGIN_WORKER_HANDSHAKE_INVALID, "methods"))?
        .iter()
        .map(|method| {
            method
                .as_str()
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .ok_or_else(|| with_detail(PLUGIN_WORKER_HANDSHAKE_INVALID, "methods"))
        })
        .collect()
}

#[cfg(test)]
#[path = "rpc_tests.rs"]
mod tests;
