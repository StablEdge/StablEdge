//! 把一个已成功的 HTTP 响应流式写入临时文件（`cloud_open` 缓存下载与 `cloud_drive` 下载共用）。
//!
//! 每收到一块回调一次累计字节；超过上限或被取消时立即停止。调用方负责失败后删掉临时文件。

use crate::commands::error::SerializableError;
use futures_util::StreamExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::AsyncWriteExt;

/// 各调用方自己的错误码（失败 / 超限 / 取消）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct StreamCodes {
    pub failed: &'static str,
    pub too_large: &'static str,
    pub cancelled: &'static str,
}

const CANCELLED_MESSAGE: &str = "download cancelled";

pub(crate) async fn write_response(
    response: reqwest::Response,
    part: &Path,
    max_bytes: u64,
    cancel: &AtomicBool,
    codes: StreamCodes,
    on_progress: &mut impl FnMut(u64),
) -> Result<u64, SerializableError> {
    let failed = |what: &str, detail: String| {
        SerializableError::new(codes.failed, format!("{what}: {detail}"))
    };
    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|e| failed("create file", e.to_string()))?;
    let mut received: u64 = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            return Err(SerializableError::new(codes.cancelled, CANCELLED_MESSAGE));
        }
        // 不带 URL：签名下载地址含临时凭证。
        let chunk = chunk.map_err(|e| failed("download stream", e.without_url().to_string()))?;
        received = received.saturating_add(chunk.len() as u64);
        if received > max_bytes {
            return Err(SerializableError::new(
                codes.too_large,
                format!("file exceeds {max_bytes} bytes"),
            ));
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| failed("write file", e.to_string()))?;
        on_progress(received);
    }
    if cancel.load(Ordering::SeqCst) {
        return Err(SerializableError::new(codes.cancelled, CANCELLED_MESSAGE));
    }
    file.flush()
        .await
        .map_err(|e| failed("flush file", e.to_string()))?;
    Ok(received)
}
