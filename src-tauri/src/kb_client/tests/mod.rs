//! kb_client 单测：文本工具、HTTP 通道、夹具驱动的帧回执、下载、写帧与上传校验。

mod download_tests;
mod fixture_tests;
mod http_tests;
mod inbox_tests;
mod mock;
mod text_tests;
mod write_tests;

use super::constants::DEFAULT_REQUEST_TIMEOUT;
use super::credentials::{CredentialSource, StorageCredential};
use super::KbClient;
use crate::credentials::LeaseError;
use futures_util::future::BoxFuture;
use std::sync::{Arc, Mutex};

pub(super) const DEVICE_ID: &str = "device-1";
pub(super) const CONTEXT_ID: &str = "ctx-1";
/// 没登录的客户端用的地址：登录判断先拦下，不会真的连。
pub(super) const UNUSED_BASE_URL: &str = "http://127.0.0.1:9";

/// 固定 token 的凭据来源：`tokens[0]` 是当前 token，每次续租换到下一个，用完了返回 `None`。
pub(super) struct FakeCredentials {
    base_url: String,
    signed_in: bool,
    tokens: Vec<String>,
    at: Mutex<usize>,
}

impl FakeCredentials {
    pub(super) fn new(base_url: &str, signed_in: bool, tokens: &[String]) -> Self {
        Self {
            base_url: base_url.to_string(),
            signed_in,
            tokens: tokens.to_vec(),
            at: Mutex::new(0),
        }
    }

    fn credential(&self, at: usize) -> StorageCredential {
        StorageCredential::new(
            &self.base_url,
            self.tokens[at].clone(),
            DEVICE_ID.to_string(),
            at as u64 + 1,
            CONTEXT_ID.to_string(),
        )
    }
}

impl CredentialSource for FakeCredentials {
    fn signed_in(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.signed_in })
    }

    fn current(&self) -> BoxFuture<'_, Result<StorageCredential, LeaseError>> {
        Box::pin(async move {
            if !self.signed_in || self.tokens.is_empty() {
                return Err(LeaseError::NotAuthenticated);
            }
            Ok(self.credential(*self.at.lock().unwrap()))
        })
    }

    fn renew<'a>(
        &'a self,
        _rejected: &'a StorageCredential,
    ) -> BoxFuture<'a, Result<Option<StorageCredential>, LeaseError>> {
        Box::pin(async move {
            let mut at = self.at.lock().unwrap();
            if *at + 1 >= self.tokens.len() {
                return Ok(None);
            }
            *at += 1;
            Ok(Some(self.credential(*at)))
        })
    }
}

pub(super) fn client(base_url: &str, signed_in: bool, tokens: &[String]) -> KbClient {
    let source = FakeCredentials::new(base_url, signed_in, tokens);
    KbClient::with_source(Arc::new(source), DEFAULT_REQUEST_TIMEOUT)
}

pub(super) fn tokens(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}
