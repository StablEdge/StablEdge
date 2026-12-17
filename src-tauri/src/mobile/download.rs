//! 手机从电脑下载（docs/手机随行配对方案.md §6.15 / §6.18）：`file.download.begin` / `chunk` / `end`。
//!
//! 与上传（`upload.rs`）对称、拉取式：`begin` 把整份内容读进内存、算好 sha256 登记下来；手机再逐块
//! `chunk` 取，取完 `end`。块数据只在宿主里走，不经前端。没动静超过 [`STALE_DOWNLOAD`] 的下载在下一次
//! 登记时作废。内容有两种来源（[`Source`]），共用同一张登记表、分块、积压上限与作废时间：
//!
//! - 产物：本模块按 `artifact_id` 在 `user.db.output` 里找到文件、经 `FileSecurityGuard` 校验路径后读；
//! - 云盘：图形版由前端 `bridgeKbDownload.ts` 自己处理（宿主把帧转给窗口，见 [`is_cloud`]）；纯终端
//!   宿主由业务层 `business::headless` 经 kb_client 取到内容后交给 [`register`]。
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::protocol::Frame;
use crate::agent_output::AgentOutputService;
use crate::state::AppState;

#[path = "download_registry.rs"]
mod registry;
use registry::*;
pub(crate) use registry::{finish, register, serve_chunk, Reply, Source};

pub const DOWNLOAD_BEGIN: &str = "file.download.begin";
pub const DOWNLOAD_CHUNK: &str = "file.download.chunk";
pub const DOWNLOAD_END: &str = "file.download.end";

/// 单个文件上限，与上传一致。
pub const MAX_DOWNLOAD_BYTES: u64 = 20 * 1024 * 1024;
/// 每块原始字节数：base64 后约 60 KiB，加上帧信封仍在 64 KiB 出站上限内。
pub const CHUNK_BYTES: usize = 45 * 1024;

const ACK_BAD_REQUEST: &str = "bad_request";
const ACK_NOT_FOUND: &str = "not_found";
const ACK_BUSY: &str = "busy";
const ACK_INTERNAL: &str = "internal";
const MSG_TOO_LARGE: &str = "too large";

pub fn is_download_frame(kind: &str) -> bool {
    matches!(kind, DOWNLOAD_BEGIN | DOWNLOAD_CHUNK | DOWNLOAD_END)
}

/// 云盘下载（§6.18）：图形版由前端处理，宿主把这些帧当业务帧转出去；纯终端宿主的业务层接手。
/// 判定：`begin` 带 `object_uuid` 且不带 `artifact_id`；`chunk` / `end` 的 download_id 以 `kd-` 开头。
pub fn is_cloud(frame: &Frame) -> bool {
    let text = |key: &str| {
        frame
            .body
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or_default()
    };
    match frame.kind.as_str() {
        DOWNLOAD_BEGIN => text("artifact_id").is_empty() && !text("object_uuid").is_empty(),
        DOWNLOAD_CHUNK | DOWNLOAD_END => text("download_id").starts_with(CLOUD_DOWNLOAD_PREFIX),
        _ => false,
    }
}

/// 校验过的产物文件。
pub struct Artifact {
    pub name: String,
    pub mime: String,
    pub path: PathBuf,
}

/// 产物 id → 本机文件。路径与桌面删除产物同一道校验（`validate_path_for_thread`）。
async fn resolve(
    state: &AppState,
    artifact_id: &str,
) -> Result<Artifact, (&'static str, &'static str)> {
    let fail = |code, message| Err((code, message));
    let service = AgentOutputService::new(state.user_root(), state.conversations_dir());
    let row = match service.get(artifact_id) {
        Ok(Some(row)) => row,
        Ok(None) => return fail(ACK_NOT_FOUND, "artifact not found"),
        Err(error) => {
            tracing::warn!(%error, "mobile companion artifact lookup failed");
            return fail(ACK_INTERNAL, "could not read the artifact list");
        }
    };
    let guard = state.fs_guard.read().await;
    let Ok(path) = guard.validate_path_for_thread(&row.stored_path, Some(&row.thread_id)) else {
        return fail(ACK_NOT_FOUND, "artifact file is not accessible");
    };
    if !path.is_file() {
        return fail(ACK_NOT_FOUND, "artifact file is missing");
    }
    Ok(Artifact {
        name: row.file_name,
        mime: row.mime_type,
        path,
    })
}

fn to_frame(re: &str, reply: Reply) -> Frame {
    match reply {
        Ok(body) => Frame::ack_ok(re, body),
        Err((code, message)) => Frame::ack_err(re, code, message),
    }
}

/// 处理一帧产物 `file.download.*`，返回要回给手机的 ack。
pub async fn handle(state: &AppState, device_id: &str, frame: &Frame) -> Frame {
    let body = &frame.body;
    let text = |key: &str| body.get(key).and_then(|v| v.as_str()).unwrap_or_default();
    match frame.kind.as_str() {
        DOWNLOAD_BEGIN => {
            let artifact_id = text("artifact_id");
            if artifact_id.is_empty() {
                return Frame::ack_err(&frame.id, ACK_BAD_REQUEST, "artifact_id is required");
            }
            match resolve(state, artifact_id).await {
                Ok(artifact) => begin(device_id, &frame.id, &artifact),
                Err((code, message)) => Frame::ack_err(&frame.id, code, message),
            }
        }
        DOWNLOAD_CHUNK => to_frame(
            &frame.id,
            serve_chunk(
                Source::Artifact,
                device_id,
                text("download_id"),
                seq_of(body),
            ),
        ),
        _ => to_frame(
            &frame.id,
            finish(Source::Artifact, device_id, text("download_id")),
        ),
    }
}

/// `chunk` 帧的 `seq`：非负整数，其余按缺失。
pub(crate) fn seq_of(body: &Value) -> Option<usize> {
    body.get("seq")
        .and_then(Value::as_u64)
        .and_then(|seq| usize::try_from(seq).ok())
}

/// 读入产物文件、登记下载。同步，便于测试。
pub fn begin(device_id: &str, re: &str, artifact: &Artifact) -> Frame {
    to_frame(re, begin_artifact(device_id, artifact))
}

fn begin_artifact(device_id: &str, artifact: &Artifact) -> Reply {
    let size = std::fs::metadata(&artifact.path)
        .map(|m| m.len())
        .unwrap_or(0);
    if size > MAX_DOWNLOAD_BYTES {
        return Err((ACK_BAD_REQUEST, MSG_TOO_LARGE));
    }
    ensure_room(usize::try_from(size).unwrap_or(usize::MAX))?;
    let data = read_capped(&artifact.path).map_err(|error| {
        tracing::warn!(%error, "mobile companion download read failed");
        (ACK_INTERNAL, "could not read the file")
    })?;
    if data.len() as u64 > MAX_DOWNLOAD_BYTES {
        return Err((ACK_BAD_REQUEST, MSG_TOO_LARGE));
    }
    register(
        Source::Artifact,
        device_id,
        &artifact.name,
        &artifact.mime,
        data,
    )
}

/// 读文件，最多读到上限多 1 字节（读的过程中文件被写大也不会占满内存）。
fn read_capped(path: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut data = Vec::new();
    std::fs::File::open(path)?
        .take(MAX_DOWNLOAD_BYTES + 1)
        .read_to_end(&mut data)?;
    Ok(data)
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
