use super::{
    logs,
    process::{PluginStdin, PluginStdout},
    protocol::{
        LifecycleEmitter, PluginLifecycleEvent, RpcRequest, RpcResponse, RpcVersion,
        MAX_FRAME_BYTES,
    },
    registry::PluginRegistry,
};
use std::{collections::HashMap, sync::Arc};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{oneshot, Mutex},
    task::JoinHandle,
};

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum WireFrame {
    Request(RpcRequest),
    Response(RpcResponse),
}

pub(super) fn spawn_stdout_reader(
    plugin_id: String,
    stdout: PluginStdout,
    stdin: Arc<Mutex<PluginStdin>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<RpcResponse>>>>,
    registry: PluginRegistry,
    logs_dir: std::path::PathBuf,
    lifecycle_emitter: Option<LifecycleEmitter>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.len() > MAX_FRAME_BYTES {
                log_protocol_error(
                    &logs_dir,
                    &plugin_id,
                    "PLUGIN_FRAME_TOO_LARGE",
                    "plugin output exceeded limit",
                );
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                    if let Some(id) = value.get("id").and_then(serde_json::Value::as_str) {
                        let response = RpcResponse {
                            jsonrpc: RpcVersion::V2,
                            id: id.to_owned(),
                            result: None,
                            error: Some(super::protocol::permanent(
                                "PLUGIN_FRAME_TOO_LARGE",
                                "plugin output exceeded limit",
                            )),
                        };
                        if value.get("method").is_some() {
                            if let Ok(mut bytes) = serde_json::to_vec(&response) {
                                bytes.push(b'\n');
                                let _ = stdin.lock().await.write_all(&bytes).await;
                            }
                        } else if let Some(sender) = pending.lock().await.remove(id) {
                            let _ = sender.send(response);
                        }
                    }
                }
                // A newline was found, therefore the next frame is still synchronized. Keep the
                // process alive and fail only the oversized request/response.
                continue;
            }
            match serde_json::from_str::<WireFrame>(&line) {
                Ok(WireFrame::Response(response)) => {
                    if let Some(sender) = pending.lock().await.remove(&response.id) {
                        let _ = sender.send(response);
                    }
                }
                Ok(WireFrame::Request(request)) => {
                    let response = RpcResponse {
                        jsonrpc: RpcVersion::V2,
                        id: request.id,
                        result: None,
                        error: Some(super::protocol::permanent(
                            "PLUGIN_PERMISSION_DENIED",
                            "host capability is not available",
                        )),
                    };
                    if let Ok(mut bytes) = serde_json::to_vec(&response) {
                        bytes.push(b'\n');
                        if stdin.lock().await.write_all(&bytes).await.is_err() {
                            break;
                        }
                    }
                }
                Err(_) => log_protocol_error(
                    &logs_dir,
                    &plugin_id,
                    "PLUGIN_INVALID_REQUEST",
                    "invalid plugin RPC frame",
                ),
            }
        }
        for (_, sender) in pending.lock().await.drain() {
            let _ = sender.send(RpcResponse {
                jsonrpc: RpcVersion::V2,
                id: String::new(),
                result: None,
                error: Some(super::protocol::transient(
                    "PLUGIN_RUNTIME_FAILED",
                    "plugin process exited",
                )),
            });
        }
        let _ = registry.set_status(&plugin_id, "failed");
        if let Some(emit) = lifecycle_emitter {
            emit(PluginLifecycleEvent {
                plugin_id,
                status: "failed".to_owned(),
                code: Some("PLUGIN_RUNTIME_FAILED".to_owned()),
            });
        }
    })
}

pub(super) fn spawn_stderr_reader(
    plugin_id: String,
    stderr: PluginStdout,
    logs_dir: std::path::PathBuf,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = logs::append(
                &logs_dir,
                "PLUGIN_STDERR",
                &line,
                "warning",
                &plugin_id,
                None,
                None,
            );
        }
    })
}

fn log_protocol_error(logs_dir: &std::path::Path, plugin_id: &str, code: &str, message: &str) {
    let _ = logs::append(logs_dir, code, message, "permanent", plugin_id, None, None);
}
