//! 手机发文件给电脑（docs/手机随行配对方案.md §6.8）：`file.begin` / `file.chunk` / `file.end`。
//!
//! 分块在宿主里收齐、校验 sha256 后落到用户目录下的收件箱（`mobile/inbox/<file_id>/<文件名>`）；
//! 手机随后在 `message.send` 的 `attachments` 里引用 `file_id`，宿主把它换成本地路径再转给前端，
//! 前端照桌面本地附件的路子（`chat_attachment_copy_local`）拷进对话的附件目录。块数据不经前端。
//!
//! 收件箱里的文件只是中转：拷进对话后就没用了，超过 [`INBOX_TTL`] 的在下一次 `file.begin` 时清掉。
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use sha2::{Digest, Sha256};

use super::file_name::clean_file_name;
use super::protocol::Frame;

pub const FILE_BEGIN: &str = "file.begin";
pub const FILE_CHUNK: &str = "file.chunk";
pub const FILE_END: &str = "file.end";

/// 单个文件上限。
pub const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// 每块原始字节数：base64 后约 60 KiB，加上帧信封仍在 64 KiB 入站上限内。
pub const CHUNK_BYTES: usize = 45 * 1024;
/// 同时在传（未 end）的总字节上限，防止手机端异常时占满内存。
const MAX_PENDING_BYTES: u64 = 64 * 1024 * 1024;
/// 没传完的上传多久没动静就作废。
const STALE_UPLOAD: Duration = Duration::from_secs(10 * 60);
/// 收件箱里已完成文件的保留时长。
const INBOX_TTL: Duration = Duration::from_secs(60 * 60);
/// 分片进度日志每隔多少片记一条（第一片和最后一片另外必记）。
const CHUNK_LOG_EVERY: u64 = 32;

struct Upload {
    device_id: String,
    name: String,
    mime: String,
    size: u64,
    data: Vec<u8>,
    received: Vec<bool>,
    touched: Instant,
}

/// 传完并校验通过、还没被 `message.send` 引用的文件。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Received {
    pub file_id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub path: String,
}

#[derive(Default)]
struct Uploads {
    pending: HashMap<String, Upload>,
    done: HashMap<String, (String, Received)>,
}

static UPLOADS: std::sync::LazyLock<Mutex<Uploads>> =
    std::sync::LazyLock::new(|| Mutex::new(Uploads::default()));

fn uploads() -> std::sync::MutexGuard<'static, Uploads> {
    UPLOADS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn is_file_frame(kind: &str) -> bool {
    matches!(kind, FILE_BEGIN | FILE_CHUNK | FILE_END)
}

/// 只留文件名本身：去掉路径、控制字符，过长截断；空名给个兜底。
fn chunk_len(size: u64, seq: usize) -> usize {
    let start = (seq * CHUNK_BYTES) as u64;
    (size.saturating_sub(start)).min(CHUNK_BYTES as u64) as usize
}

fn chunk_count(size: u64) -> usize {
    size.div_ceil(CHUNK_BYTES as u64) as usize
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 处理一帧 `file.*`，返回要回给手机的 ack。`inbox` 是收件箱根目录。
pub fn handle(device_id: &str, frame: &Frame, inbox: &Path) -> Frame {
    let started = Instant::now();
    let ack = dispatch(device_id, frame, inbox);
    log_step(device_id, frame, &ack, started.elapsed());
    ack
}

/// 每一步记一行：手机上附件卡住时，看得出是没收到 begin、断在第几块，还是 end 校验失败。
/// 成功的块只记第 0 块、每第 32 块和最后一块，免得一个 20 MB 文件刷几百行。
fn log_step(device_id: &str, frame: &Frame, ack: &Frame, elapsed: Duration) {
    let body = &frame.body;
    let ok = ack
        .body
        .get("ok")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let code = ack.body.get("code").and_then(|v| v.as_str()).unwrap_or("");
    let message = ack
        .body
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let file_id = body
        .get("file_id")
        .or_else(|| ack.body.get("file_id"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ms = elapsed.as_millis() as u64;
    match frame.kind.as_str() {
        FILE_BEGIN => {
            let size = body.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let mime = body.get("mime").and_then(|v| v.as_str()).unwrap_or("");
            if ok {
                tracing::info!(
                    device_id,
                    file_id,
                    size,
                    chunks = chunk_count(size),
                    mime,
                    ms,
                    "mobile upload begin"
                );
            } else {
                tracing::warn!(
                    device_id,
                    size,
                    mime,
                    code,
                    message,
                    ms,
                    "mobile upload begin rejected"
                );
            }
        }
        FILE_CHUNK => {
            let seq = body.get("seq").and_then(|v| v.as_u64()).unwrap_or(u64::MAX);
            if !ok {
                tracing::warn!(
                    device_id,
                    file_id,
                    seq,
                    code,
                    message,
                    ms,
                    "mobile upload chunk rejected"
                );
                return;
            }
            let total = uploads().pending.get(file_id).map(|u| {
                (
                    u.received.len(),
                    u.received.iter().filter(|got| **got).count(),
                )
            });
            let (chunks, got) = total.unwrap_or((0, 0));
            if seq == 0 || seq.is_multiple_of(CHUNK_LOG_EVERY) || seq + 1 == chunks as u64 {
                tracing::info!(
                    device_id,
                    file_id,
                    seq,
                    chunks,
                    got,
                    ms,
                    "mobile upload chunk"
                );
            }
        }
        _ => {
            if ok {
                let size = ack.body.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                tracing::info!(device_id, file_id, size, ms, "mobile upload done");
            } else {
                tracing::warn!(
                    device_id,
                    file_id,
                    code,
                    message,
                    ms,
                    "mobile upload end rejected"
                );
            }
        }
    }
}

fn dispatch(device_id: &str, frame: &Frame, inbox: &Path) -> Frame {
    let body = &frame.body;
    let text = |key: &str| body.get(key).and_then(|v| v.as_str()).unwrap_or_default();
    match frame.kind.as_str() {
        FILE_BEGIN => {
            let size = body.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            begin(
                device_id,
                &frame.id,
                text("name"),
                size,
                text("mime"),
                inbox,
            )
        }
        FILE_CHUNK => {
            let seq = body.get("seq").and_then(|v| v.as_u64()).map(|s| s as usize);
            chunk(device_id, &frame.id, text("file_id"), seq, text("data"))
        }
        _ => end(device_id, &frame.id, text("file_id"), text("sha256"), inbox),
    }
}

fn begin(device_id: &str, re: &str, name: &str, size: u64, mime: &str, inbox: &Path) -> Frame {
    if size == 0 || size > MAX_FILE_BYTES {
        return Frame::ack_err(re, "bad_request", "file size must be 1 byte to 20 MB");
    }
    sweep(inbox);
    let mut state = uploads();
    let pending: u64 = state.pending.values().map(|u| u.size).sum();
    if pending + size > MAX_PENDING_BYTES {
        return Frame::ack_err(re, "busy", "too many files in flight");
    }
    let file_id = format!("mf-{}", uuid::Uuid::new_v4().simple());
    state.pending.insert(
        file_id.clone(),
        Upload {
            device_id: device_id.to_owned(),
            name: clean_file_name(name),
            mime: mime.chars().take(100).collect(),
            size,
            data: vec![0; size as usize],
            received: vec![false; chunk_count(size)],
            touched: Instant::now(),
        },
    );
    Frame::ack_ok(
        re,
        serde_json::json!({ "file_id": file_id, "chunk_size": CHUNK_BYTES }),
    )
}

fn chunk(device_id: &str, re: &str, file_id: &str, seq: Option<usize>, data: &str) -> Frame {
    let mut state = uploads();
    let Some(upload) = state
        .pending
        .get_mut(file_id)
        .filter(|u| u.device_id == device_id)
    else {
        return Frame::ack_err(re, "not_found", "unknown file_id");
    };
    let Some(seq) = seq.filter(|s| *s < upload.received.len()) else {
        return Frame::ack_err(re, "bad_request", "seq out of range");
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
        return Frame::ack_err(re, "bad_request", "data is not base64");
    };
    if bytes.len() != chunk_len(upload.size, seq) {
        return Frame::ack_err(re, "bad_request", "chunk has the wrong length");
    }
    let start = seq * CHUNK_BYTES;
    upload.data[start..start + bytes.len()].copy_from_slice(&bytes);
    upload.received[seq] = true;
    upload.touched = Instant::now();
    Frame::ack_ok(re, serde_json::json!({ "seq": seq }))
}

fn end(device_id: &str, re: &str, file_id: &str, sha256: &str, inbox: &Path) -> Frame {
    let mut state = uploads();
    if state
        .pending
        .get(file_id)
        .is_none_or(|u| u.device_id != device_id)
    {
        return Frame::ack_err(re, "not_found", "unknown file_id");
    }
    if state.pending[file_id].received.iter().any(|got| !got) {
        return Frame::ack_err(re, "bad_request", "some chunks are missing");
    }
    let Some(upload) = state.pending.remove(file_id) else {
        return Frame::ack_err(re, "not_found", "unknown file_id");
    };
    if !hex(&Sha256::digest(&upload.data)).eq_ignore_ascii_case(sha256.trim()) {
        return Frame::ack_err(re, "bad_request", "sha256 mismatch");
    }
    let dir = inbox.join(file_id);
    let path = dir.join(&upload.name);
    if let Err(error) =
        std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&path, &upload.data))
    {
        tracing::warn!(%error, "mobile companion upload write failed");
        return Frame::ack_err(re, "internal", "could not save the file");
    }
    let received = Received {
        file_id: file_id.to_owned(),
        name: upload.name,
        mime: upload.mime,
        size: upload.size,
        path: path.to_string_lossy().into_owned(),
    };
    state
        .done
        .insert(file_id.to_owned(), (device_id.to_owned(), received));
    Frame::ack_ok(re, serde_json::json!({ "size": upload.size }))
}

/// `message.send` 引用的 file_id 换成已收好的文件；不是这台手机传的、或没传完的返回 Err(那个 id)。
/// 换出去的不再留在表里：同一个文件只能附一次。
pub fn take(device_id: &str, file_ids: &[String]) -> Result<Vec<Received>, String> {
    let mut state = uploads();
    let foreign = |id: &&String| {
        state
            .done
            .get(*id)
            .is_none_or(|(owner, _)| owner != device_id)
    };
    if let Some(missing) = file_ids.iter().find(foreign) {
        return Err(missing.clone());
    }
    Ok(file_ids
        .iter()
        .filter_map(|id| state.done.remove(id).map(|(_, received)| received))
        .collect())
}

/// `message.send` 的 `attachments: [file_id]` 原地换成 `[{file_id, name, mime, size, path}]`。
/// 没带附件时什么也不做；引用了没收好的文件返回 Err(那个 id)。
/// `kb.upload` 的单个 `file_id` 同样换成 `file: {file_id, name, mime, size, path}`（§6.18）。
pub fn resolve_attachments(device_id: &str, body: &mut serde_json::Value) -> Result<(), String> {
    if let Some(id) = body
        .get("file_id")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
    {
        let received = take(device_id, std::slice::from_ref(&id))?;
        body["file"] = serde_json::to_value(received.first()).unwrap_or_default();
    }
    let Some(list) = body.get("attachments").and_then(|v| v.as_array()) else {
        return Ok(());
    };
    let ids: Vec<String> = list
        .iter()
        .map(|v| v.as_str().unwrap_or_default().to_owned())
        .collect();
    let received = take(device_id, &ids)?;
    body["attachments"] = serde_json::to_value(received).unwrap_or_default();
    Ok(())
}

/// 作废没动静的上传，删掉收件箱里过期的文件夹。
fn sweep(inbox: &Path) {
    {
        let mut state = uploads();
        state
            .pending
            .retain(|_, upload| upload.touched.elapsed() < STALE_UPLOAD);
    }
    let Ok(entries) = std::fs::read_dir(inbox) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > INBOX_TTL);
        if old {
            let id = entry.file_name().to_string_lossy().into_owned();
            uploads().done.remove(&id);
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

pub fn inbox_dir(user_root: &Path) -> PathBuf {
    user_root.join("mobile").join("inbox")
}

#[cfg(test)]
#[path = "upload_tests.rs"]
mod tests;
