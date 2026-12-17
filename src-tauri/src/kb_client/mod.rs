//! 宿主侧 Storage 知识库客户端：让纯终端宿主（以及以后的图形版）不经前端也能给手机随行
//! 提供知识库读写（`docs/手机随行配对方案.md` §6.18）。不依赖 tauri，两种构建都编进来。
//!
//! 分层：
//! - [`http`]：租约（[`credentials`]）、请求头、统一信封、401 续一次、改密门禁上报、超时；
//! - [`api`]：Storage 端点与前置校验，返回 [`wire`] 里的宽松类型；
//! - [`tree`] / [`textkb`] / [`index`]：入口计数、同级顺序、文本知识库装配与搜索索引缓存；
//! - [`mobile_read`]：七个只读帧，回执字段与前端 `bridgeKb.ts` 逐字段一致；
//! - [`download`]：云盘文件下载，复用 `cloud_drive::download::fetch_attachment`；
//! - [`api_write`] / [`mobile_write`] / [`inbox`]：七个写帧（薄 HTTP 封装，同前端
//!   `bridgeKbWrite.ts`），`kb.upload` 复用 `cloud_drive::upload::upload_from_path`；
//! - [`shared`]：宿主共用的一份客户端与截止时间包装（手机随行、终端桥只读浏览）。
//!
//! 对外只给 [`KbClient`]：mobile 路由（B1 的 `BusinessHost`）按帧类型委托给它的入口方法。
//! 整帧截止时间（[`FRAME_DEADLINE`]）由调用方在外面包 `tokio::time::timeout`，超时回
//! [`KbClient::deadline_exceeded`]。错误码见 `docs/error-codes.md` §76。

mod api;
mod api_write;
mod codes;
mod constants;
mod credentials;
mod download;
mod error;
mod frame;
mod http;
mod inbox;
mod index;
mod mobile_read;
mod mobile_write;
mod read_types;
mod shared;
mod text;
mod textkb;
mod tree;
mod wire;
mod write_types;

#[cfg(test)]
mod tests;

pub use codes::{KB_READ_TYPES, KB_WRITE_TYPES};
pub use constants::{DEFAULT_REQUEST_TIMEOUT, FRAME_DEADLINE};
pub use download::KbBlob;
pub use error::{KbAckError, KbError};
/// 宿主里共用的一份客户端与截止时间包装（手机随行、终端桥共用）。
#[cfg_attr(feature = "me", allow(unused_imports))]
pub(crate) use shared::{host_codes, shared_client, within};

use crate::credentials::CredentialBroker;
use credentials::{BrokerSource, CredentialSource};
use futures_util::future::BoxFuture;
use http::StorageHttp;
use index::{ClearOnDrop, DocIndexCache};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;

/// 手机知识库请求的客户端。建一次即可（内部的 HTTP 连接池与索引缓存共享），`Clone` 很便宜。
#[derive(Clone)]
pub struct KbClient {
    http: Arc<StorageHttp>,
    index: Arc<DocIndexCache>,
}

impl KbClient {
    /// 生产构造：凭据每次请求向宿主 broker 取租约，kb_client 不持有 token。
    /// `request_timeout` 是单个 Storage 请求的总时长，一般传 [`DEFAULT_REQUEST_TIMEOUT`]。
    pub fn from_broker(broker: Arc<CredentialBroker>, request_timeout: Duration) -> Self {
        Self::with_source(Arc::new(BrokerSource::new(broker)), request_timeout)
    }

    pub(crate) fn with_source(
        source: Arc<dyn CredentialSource>,
        request_timeout: Duration,
    ) -> Self {
        Self {
            http: Arc::new(StorageHttp::new(source, request_timeout)),
            index: Arc::new(DocIndexCache::default()),
        }
    }

    /// 只读帧（[`KB_READ_TYPES`]）。成功返回 ack 的 body；顺序同前端 `handleKb`：
    /// 未知帧 → `bad_request`「unsupported」，再判登录，最后才校验参数。
    pub fn kb_read<'a>(
        &'a self,
        kind: &'a str,
        body: &'a Value,
    ) -> BoxFuture<'a, Result<Value, KbAckError>> {
        Box::pin(async move {
            if !KB_READ_TYPES.contains(&kind) {
                return Err(KbError::bad_request(codes::MSG_UNSUPPORTED).to_ack());
            }
            if !self.http.signed_in().await {
                return Err(failed(kind, KbError::not_signed_in()));
            }
            mobile_read::read_frame(&self.http, &self.index, kind, body)
                .await
                .map_err(|error| failed(kind, error))
        })
    }

    /// 云盘文件下载（`file.download.begin {object_uuid}`）：返回文件名、类型与内容，
    /// 分块、sha256 与 `busy` 由调用方的下载流程做。下载可能比一般的帧慢，
    /// 调用方包的截止时间按下载场景定（只读帧用 [`FRAME_DEADLINE`]）。
    pub fn kb_fetch_content<'a>(
        &'a self,
        object_uuid: &'a str,
    ) -> BoxFuture<'a, Result<KbBlob, KbAckError>> {
        Box::pin(async move {
            // 同前端 `handleKbDownload`：空 uuid 先于登录判断。
            if object_uuid.is_empty() {
                return Err(KbError::bad_request(codes::MSG_OBJECT_UUID_REQUIRED).to_ack());
            }
            if !self.http.signed_in().await {
                return Err(failed(codes::KB_DOWNLOAD_BEGIN, KbError::not_signed_in()));
            }
            download::fetch_content(&self.http, object_uuid)
                .await
                .map_err(|error| failed(codes::KB_DOWNLOAD_BEGIN, error))
        })
    }

    /// 写帧（[`KB_WRITE_TYPES`]）。成功返回 ack 的 body；顺序同前端 `handleKbWrite`：
    /// 未知帧 → `bad_request`「unsupported」，未登录直接回；处理函数跑过（不论成败、
    /// 含被截止时间取消）就作废搜索索引，手机自己刷新列表，宿主不推送。
    pub fn kb_write<'a>(
        &'a self,
        kind: &'a str,
        body: &'a Value,
    ) -> BoxFuture<'a, Result<Value, KbAckError>> {
        Box::pin(async move {
            if !KB_WRITE_TYPES.contains(&kind) {
                return Err(KbError::bad_request(codes::MSG_UNSUPPORTED).to_ack());
            }
            if !self.http.signed_in().await {
                return Err(failed(kind, KbError::not_signed_in()));
            }
            let _invalidate = ClearOnDrop(&self.index);
            mobile_write::write_frame(&self.http, kind, body)
                .await
                .map_err(|error| failed(kind, error))
        })
    }

    /// 调用方的整帧截止时间到了：回 `desktop_unavailable`「云端暂时无法访问」。
    pub fn deadline_exceeded() -> KbAckError {
        KbError::unreachable().to_ack()
    }
}

/// 别的模块单测用：没登录的客户端，不会发出任何请求。
#[cfg(test)]
pub(crate) fn signed_out_for_tests() -> KbClient {
    tests::client(tests::UNUSED_BASE_URL, false, &[])
}

/// 失败日志只记帧类型、§76 码、HTTP 状态与信封码，不记 message。
fn failed(kind: &str, error: KbError) -> KbAckError {
    let ack = error.to_ack();
    tracing::warn!(
        kind,
        host_code = ack.host_code,
        status = error.status,
        storage_code = error.storage_code,
        "kb frame failed"
    );
    ack
}
