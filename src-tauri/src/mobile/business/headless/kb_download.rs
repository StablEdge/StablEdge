//! 云盘文件下载（bridgeKbDownload.ts `handleKbDownload`，§6.18）：带 `object_uuid` 的 `begin` 与
//! `kd-` 开头的 `chunk` / `end`。产物下载在进业务层之前已由 `mobile/download.rs::handle` 处理，到这里的
//! 只有云盘这三种（`server.rs` 按 `download::is_cloud` 分流）。
//!
//! 内容经 [`KbClient::kb_fetch_content`] 取（空 uuid、登录、目录、20 MB 上限都在它里面，顺序同前端），
//! 登记、分块、积压上限与作废时间复用产物下载的同一套（`download::register` / `serve_chunk` / `finish`）。
use serde_json::Value;

use super::super::super::download::{self, Reply, Source};
use super::ack::{str_of, Ack, Fail};
use super::kb;
use crate::kb_client::KbClient;

/// 这一帧是下载帧（到业务层的只会是云盘下载）。
pub(super) fn is_download(kind: &str) -> bool {
    download::is_download_frame(kind)
}

pub(super) async fn handle(device_id: &str, kind: &str, body: &Value) -> Ack {
    handle_with(kb::client(), device_id, kind, body).await
}

async fn handle_with(client: &KbClient, device_id: &str, kind: &str, body: &Value) -> Ack {
    let download_id = str_of(body, "download_id");
    match kind {
        download::DOWNLOAD_BEGIN => begin(client, device_id, str_of(body, "object_uuid")).await,
        download::DOWNLOAD_CHUNK => answer(download::serve_chunk(
            Source::Cloud,
            device_id,
            download_id,
            download::seq_of(body),
        )),
        _ => answer(download::finish(Source::Cloud, device_id, download_id)),
    }
}

async fn begin(client: &KbClient, device_id: &str, object_uuid: &str) -> Ack {
    let blob = kb::within_deadline(client.kb_fetch_content(object_uuid)).await?;
    answer(download::register(
        Source::Cloud,
        device_id,
        &blob.name,
        &blob.mime,
        blob.bytes,
    ))
}

fn answer(reply: Reply) -> Ack {
    reply.map_err(|(code, message)| Fail::new(code, message))
}

#[cfg(test)]
#[path = "kb_download_tests.rs"]
mod tests;
