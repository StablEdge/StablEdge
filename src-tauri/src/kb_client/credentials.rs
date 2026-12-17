//! Storage 请求用的凭据：每次请求向宿主 [`CredentialBroker`] 取租约，kb_client 不缓存 token。
//! 测试换成固定 token 的实现（`tests::FakeCredentials`），不碰真实 broker。

use super::constants::{LEASE_MINIMUM_TTL_SECS, LEASE_RENEW_TTL_SECS, PATH_SEPARATOR};
use crate::credentials::{CredentialBroker, CredentialLease, LeaseError, LeaseRequest, TokenScope};
use futures_util::future::BoxFuture;
use std::fmt;
use std::sync::Arc;
use zeroize::Zeroizing;

/// 一次请求用到的凭据。token 用 [`Zeroizing`] 存放，丢弃时清零；`Debug` 手写，token 打成 `***`。
pub(crate) struct StorageCredential {
    /// userbackend 源站，去掉末尾 `/`。
    pub(crate) base_url: String,
    pub(crate) token: Zeroizing<String>,
    pub(crate) device_id: String,
    pub(crate) generation: u64,
    pub(crate) auth_context_id: String,
}

const REDACTED: &str = "***";

impl fmt::Debug for StorageCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StorageCredential")
            .field("base_url", &self.base_url)
            .field("token", &REDACTED)
            .field("device_id", &self.device_id)
            .field("generation", &self.generation)
            .field("auth_context_id", &self.auth_context_id)
            .finish()
    }
}

impl StorageCredential {
    pub(crate) fn new(
        base_url: &str,
        token: String,
        device_id: String,
        generation: u64,
        auth_context_id: String,
    ) -> Self {
        Self {
            base_url: base_url.trim_end_matches(PATH_SEPARATOR).to_string(),
            token: Zeroizing::new(token),
            device_id,
            generation,
            auth_context_id,
        }
    }

    fn from_lease(lease: CredentialLease) -> Self {
        Self::new(
            &lease.backend_url,
            lease.token,
            lease.device_uuid,
            lease.generation,
            lease.auth_context_id,
        )
    }

    /// 续租拿到的是不是被拒的那一份（代号和 token 都没变）。
    pub(crate) fn same_as(&self, other: &Self) -> bool {
        self.generation == other.generation && self.token.as_str() == other.token.as_str()
    }
}

/// 凭据来源。三个方法都不得把 token 写进日志或错误。
pub(crate) trait CredentialSource: Send + Sync {
    /// 宿主当前有没有登录会话（对应前端 `kbSignedIn()`）。
    fn signed_in(&self) -> BoxFuture<'_, bool>;
    /// 当前可用的凭据。
    fn current(&self) -> BoxFuture<'_, Result<StorageCredential, LeaseError>>;
    /// 401 之后再要一份；拿到的还是 `rejected` 时返回 `None`，调用方不再重发。
    fn renew<'a>(
        &'a self,
        rejected: &'a StorageCredential,
    ) -> BoxFuture<'a, Result<Option<StorageCredential>, LeaseError>>;
}

/// 生产实现：包一层宿主 broker。
pub(crate) struct BrokerSource {
    broker: Arc<CredentialBroker>,
}

impl BrokerSource {
    pub(crate) fn new(broker: Arc<CredentialBroker>) -> Self {
        Self { broker }
    }
}

impl CredentialSource for BrokerSource {
    fn signed_in(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.broker.snapshot().await.is_some() })
    }

    fn current(&self) -> BoxFuture<'_, Result<StorageCredential, LeaseError>> {
        Box::pin(async move {
            let lease = self
                .broker
                .ensure_lease(LeaseRequest {
                    minimum_ttl_secs: Some(LEASE_MINIMUM_TTL_SECS),
                    scope: TokenScope::Effective,
                    ..Default::default()
                })
                .await?;
            Ok(StorageCredential::from_lease(lease))
        })
    }

    fn renew<'a>(
        &'a self,
        rejected: &'a StorageCredential,
    ) -> BoxFuture<'a, Result<Option<StorageCredential>, LeaseError>> {
        Box::pin(async move {
            // 绑定被拒那份的登录上下文：中途切了账号就明确失败，不落到新身份下重发。
            let lease = self
                .broker
                .ensure_lease(LeaseRequest {
                    auth_context_id: Some(rejected.auth_context_id.clone()),
                    minimum_ttl_secs: Some(LEASE_RENEW_TTL_SECS),
                    scope: TokenScope::Effective,
                    ..Default::default()
                })
                .await?;
            let next = StorageCredential::from_lease(lease);
            Ok((!next.same_as(rejected)).then_some(next))
        })
    }
}
