//! 手机下载的登记表（`download.rs` 的子模块）：产物与云盘两种来源共用同一张表、分块、积压上限
//! [`MAX_PENDING_BYTES`] 与作废时间 [`STALE_DOWNLOAD`]。内容读进内存、算好 sha256 后由 [`register`]
//! 登记；手机按 download_id 逐块 [`serve_chunk`]，取完 [`finish`]。
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{ACK_BAD_REQUEST, ACK_BUSY, ACK_NOT_FOUND, CHUNK_BYTES};

/// 同时打开（未 end）的下载总字节上限。
pub(super) const MAX_PENDING_BYTES: usize = 64 * 1024 * 1024;
/// 多久没取块就作废。
pub(super) const STALE_DOWNLOAD: Duration = Duration::from_secs(10 * 60);
/// 产物下载的 download_id 前缀。
pub(super) const ARTIFACT_DOWNLOAD_PREFIX: &str = "md-";
/// 云盘文件的 download_id 前缀（前端 `bridgeKbDownload.ts` 的 `KB_DOWNLOAD_PREFIX`）。
pub(super) const CLOUD_DOWNLOAD_PREFIX: &str = "kd-";
pub(super) const UNKNOWN_ARTIFACT_DOWNLOAD: &str = "unknown download_id";
/// 云盘下载找不到时的说明（同前端 `bridgeKbDownload.ts`）。
pub(super) const UNKNOWN_CLOUD_DOWNLOAD: &str = "unknown download";
pub(super) const MSG_BUSY: &str = "too many downloads in flight";
pub(super) const MSG_SEQ: &str = "seq out of range";

/// 下载内容的来源：id 前缀与「找不到」的说明各照各的前端，其余流程一样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Source {
    Artifact,
    Cloud,
}

impl Source {
    fn prefix(self) -> &'static str {
        match self {
            Source::Artifact => ARTIFACT_DOWNLOAD_PREFIX,
            Source::Cloud => CLOUD_DOWNLOAD_PREFIX,
        }
    }

    fn unknown(self) -> &'static str {
        match self {
            Source::Artifact => UNKNOWN_ARTIFACT_DOWNLOAD,
            Source::Cloud => UNKNOWN_CLOUD_DOWNLOAD,
        }
    }

    /// 能取的块数：云盘空文件也给取第 0 块（前端 `Math.max(chunks, 1)`）。
    fn chunk_limit(self, size: usize) -> usize {
        match self {
            Source::Artifact => chunk_count(size),
            Source::Cloud => chunk_count(size).max(1),
        }
    }
}

/// 处理结果：成功是 ack 的其余字段，失败是（回执码，说明）。
pub(crate) type Reply = Result<Value, (&'static str, &'static str)>;

struct Download {
    device_id: String,
    data: Vec<u8>,
    touched: Instant,
}

static DOWNLOADS: std::sync::LazyLock<Mutex<HashMap<String, Download>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

fn downloads() -> std::sync::MutexGuard<'static, HashMap<String, Download>> {
    DOWNLOADS.lock().unwrap_or_else(|e| e.into_inner())
}

fn chunk_count(size: usize) -> usize {
    size.div_ceil(CHUNK_BYTES)
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 先清掉作废的，再看积压的加上这一份会不会超过 [`MAX_PENDING_BYTES`]。
pub(super) fn ensure_room(size: usize) -> Result<(), (&'static str, &'static str)> {
    sweep();
    let pending: usize = downloads().values().map(|d| d.data.len()).sum();
    if pending.saturating_add(size) > MAX_PENDING_BYTES {
        return Err((ACK_BUSY, MSG_BUSY));
    }
    Ok(())
}

/// 登记一份已读进内存的内容（大小上限由来源各自先查过），回 begin 的回执字段。
pub(crate) fn register(
    source: Source,
    device_id: &str,
    name: &str,
    mime: &str,
    data: Vec<u8>,
) -> Reply {
    ensure_room(data.len())?;
    let download_id = format!("{}{}", source.prefix(), uuid::Uuid::new_v4().simple());
    let body = serde_json::json!({
        "download_id": download_id,
        "name": name,
        "mime": mime,
        "size": data.len(),
        "chunk_size": CHUNK_BYTES,
        "chunks": chunk_count(data.len()),
        "sha256": hex(&Sha256::digest(&data)),
    });
    downloads().insert(
        download_id,
        Download {
            device_id: device_id.to_owned(),
            data,
            touched: Instant::now(),
        },
    );
    Ok(body)
}

/// 取一块；只有登记它的那台手机取得到。
pub(crate) fn serve_chunk(
    source: Source,
    device_id: &str,
    download_id: &str,
    seq: Option<usize>,
) -> Reply {
    let mut state = downloads();
    let Some(download) = state
        .get_mut(download_id)
        .filter(|d| d.device_id == device_id)
    else {
        return Err((ACK_NOT_FOUND, source.unknown()));
    };
    let Some(seq) = seq.filter(|s| *s < source.chunk_limit(download.data.len())) else {
        return Err((ACK_BAD_REQUEST, MSG_SEQ));
    };
    download.touched = Instant::now();
    let start = (seq * CHUNK_BYTES).min(download.data.len());
    let stop = (start + CHUNK_BYTES).min(download.data.len());
    let data = base64::engine::general_purpose::STANDARD.encode(&download.data[start..stop]);
    Ok(serde_json::json!({ "seq": seq, "data": data }))
}

/// 取完：注销这份下载。
pub(crate) fn finish(source: Source, device_id: &str, download_id: &str) -> Reply {
    let mut state = downloads();
    if state
        .get(download_id)
        .is_none_or(|d| d.device_id != device_id)
    {
        return Err((ACK_NOT_FOUND, source.unknown()));
    }
    state.remove(download_id);
    Ok(serde_json::json!({}))
}

fn sweep() {
    downloads().retain(|_, d| d.touched.elapsed() < STALE_DOWNLOAD);
}
