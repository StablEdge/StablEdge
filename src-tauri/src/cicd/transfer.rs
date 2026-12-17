//! 原始传输：日志文本（只留尾部）与产物流式下载。
//!
//! 平台常把日志 / 产物 302 到短时签名地址：第二跳不带令牌，且只允许 https。

use std::path::Path;

use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use super::codes;
use super::constants as c;
use crate::forge::client::{status_error, ForgeClient};
use crate::forge::types::{ForgeError, ForgeResult};

const MAX_FOREIGN_REDIRECTS: usize = 5;
const STATUS_NOT_FOUND: u16 = 404;
const STATUS_GONE: u16 = 410;

fn download_failed(message: &str) -> ForgeError {
    ForgeError::new(codes::DOWNLOAD_FAILED, message.into())
}

/// 第一跳带令牌；若是 3xx 则不带令牌去取签名地址。
async fn open(client: &ForgeClient, template: &str, path: &str) -> ForgeResult<reqwest::Response> {
    let first = client.get_raw(template, path, c::TRANSFER_TIMEOUT).await?;
    let status = first.status();
    if status.is_success() {
        return Ok(first);
    }
    if status.is_redirection() {
        let location = first
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| download_failed("平台返回了无效的跳转"))?;
        let url = url::Url::parse(location).map_err(|_| download_failed("平台返回了无效的跳转"))?;
        if url.scheme() != crate::forge::constants::SCHEME_HTTPS {
            return Err(download_failed("下载地址不是 https"));
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(MAX_FOREIGN_REDIRECTS))
            .timeout(c::TRANSFER_TIMEOUT)
            .user_agent(crate::forge::constants::USER_AGENT)
            .build()
            .map_err(|_| download_failed("无法创建网络客户端"))?;
        let second = http
            .get(url)
            .send()
            .await
            .map_err(|_| download_failed("下载中断"))?;
        if second.status().is_success() {
            return Ok(second);
        }
        return Err(download_failed("下载地址已失效，请重试"));
    }
    let code = status.as_u16();
    if code == STATUS_NOT_FOUND || code == STATUS_GONE {
        return Err(ForgeError::new(
            codes::NOT_FOUND,
            "日志或产物不存在（可能已过期）".into(),
        ));
    }
    Err(status_error(code, &serde_json::Value::Null))
}

/// 读取文本，只保留最后 `max_bytes` 字节；返回（文本，是否截断）。
pub async fn fetch_text_tail(
    client: &ForgeClient,
    template: &str,
    path: &str,
    max_bytes: usize,
) -> ForgeResult<(String, bool)> {
    let response = open(client, template, path).await?;
    let mut stream = response.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| download_failed("读取日志中断"))?;
        buf.extend_from_slice(&chunk);
        if buf.len() > max_bytes {
            let cut = buf.len() - max_bytes;
            buf.drain(..cut);
            truncated = true;
        }
    }
    let text = String::from_utf8_lossy(&buf).into_owned();
    Ok((client.scrub_text(&text), truncated))
}

/// 流式下载到 `dest`（先写 `.part` 再改名）；`on_progress(已收, 总数)`。
pub async fn download_to(
    client: &ForgeClient,
    template: &str,
    path: &str,
    dest: &Path,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> ForgeResult<u64> {
    let response = open(client, template, path).await?;
    let total = response.content_length();
    if total.is_some_and(|t| t > c::ARTIFACT_MAX_BYTES) {
        return Err(download_failed("产物超过体积上限"));
    }
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|_| download_failed("无法创建下载目录"))?;
    }
    let partial = dest.with_extension(partial_extension(dest));
    let mut file = tokio::fs::File::create(&partial)
        .await
        .map_err(|_| download_failed("无法写入下载文件"))?;
    let mut received: u64 = 0;
    let mut stream = response.bytes_stream();
    let outcome: ForgeResult<()> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| download_failed("下载中断"))?;
            received += chunk.len() as u64;
            if received > c::ARTIFACT_MAX_BYTES {
                return Err(download_failed("产物超过体积上限"));
            }
            file.write_all(&chunk)
                .await
                .map_err(|_| download_failed("无法写入下载文件"))?;
            on_progress(received, total);
        }
        file.flush()
            .await
            .map_err(|_| download_failed("无法写入下载文件"))
    }
    .await;
    drop(file);
    if let Err(error) = outcome {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }
    tokio::fs::rename(&partial, dest)
        .await
        .map_err(|_| download_failed("无法写入下载文件"))?;
    Ok(received)
}

fn partial_extension(dest: &Path) -> String {
    let suffix = c::PARTIAL_SUFFIX.trim_start_matches('.');
    match dest.extension().and_then(|e| e.to_str()) {
        Some(ext) => format!("{ext}.{suffix}"),
        None => suffix.to_string(),
    }
}
