use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

use crate::host::oauth_flow::{FlowFailure, FlowNotifier};
use crate::plugin::manifest::{
    PluginCredentialManifest, PluginOAuthClientAuth, PluginOAuthManifest, PluginOAuthTokenMethod,
    PluginOAuthTokenRequestEncoding,
};
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, LEGACY_KEY_GC_MIN_VERSION,
};
use crate::security::keyring::ApiKeyStore;
use crate::state::{AccountScope, AccountScopeSnapshot};

const OAUTH_SESSION_VERSION: u8 = 1;
const DEFAULT_MINIMUM_TTL_SECS: i64 = 120;
const MAX_TOKEN_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_OAUTH_TOKEN_BYTES: usize = 64 * 1024;
const TOKEN_TIMEOUT: Duration = Duration::from_secs(30);
const AUTHORIZATION_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub const CUSTOM_CALLBACK_URI: &str = crate::product::PLUGIN_OAUTH_CALLBACK_URI;
const LOOPBACK_CALLBACK_PATH: &str = "/plugin-oauth/callback";

pub type OAuthFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginOAuthSession {
    pub version: u8,
    pub generation: u64,
    #[serde(default)]
    pub binding_hash: String,
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    pub saved_at: i64,
    #[serde(default)]
    pub reauth_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error_code: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginOAuthStatus {
    pub authorized: bool,
    pub client_secret_configured: bool,
    pub expires_at: Option<i64>,
    pub needs_reauthorization: bool,
    pub last_error_code: Option<String>,
    pub metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginOAuthBeginResult {
    pub authorization_url: String,
    pub callback_mode: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone)]
pub struct PluginOAuthLease {
    pub access_token: String,
}

#[derive(Debug, Clone)]
pub enum OAuthGrant {
    AuthorizationCode {
        code: String,
        code_verifier: String,
        redirect_uri: String,
    },
    RefreshToken {
        refresh_token: String,
    },
}

#[derive(Debug, Clone)]
pub struct OAuthTokenRequest {
    pub oauth: PluginOAuthManifest,
    pub grant: OAuthGrant,
    pub client_secret: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OAuthTokenHttpResponse {
    pub status: u16,
    pub body: Value,
    pub retry_after_seconds: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OAuthTransportErrorKind {
    Transient,
    InvalidResponse,
    /// 不重试的拒绝，带上报给插件的错误码（中转刷新用，见 `relay`）。
    Rejected(&'static str),
}

#[derive(Debug, Clone)]
pub struct OAuthTransportError {
    pub kind: OAuthTransportErrorKind,
    pub message: String,
}

pub trait OAuthTransport: Send + Sync {
    fn exchange<'a>(
        &'a self,
        request: OAuthTokenRequest,
    ) -> OAuthFuture<'a, Result<OAuthTokenHttpResponse, OAuthTransportError>>;
}

pub trait PluginOAuthStore: Send + Sync {
    fn load(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, String>;
    fn store(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
        value: &str,
    ) -> Result<(), String>;
    fn delete(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<(), String>;
}

#[derive(Debug, Clone)]
pub struct PluginOAuthError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
}

impl std::fmt::Display for PluginOAuthError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}:{}", self.code, self.message)
    }
}

impl std::error::Error for PluginOAuthError {}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
struct OAuthSlotKey {
    tenant_id: String,
    user_hash: String,
    plugin_id: String,
    credential_id: String,
}

#[derive(Debug, Clone)]
struct BackoffState {
    failures: u32,
    retry_at: Instant,
}

struct PendingOAuthFlow {
    scope: AccountScopeSnapshot,
    plugin_id: String,
    plugin_version: String,
    credential_id: String,
    code_verifier: String,
    redirect_uri: String,
    expires_at: Instant,
    /// 桥层认的标识：sha256(state) 前 16 字节（`host::oauth_flow::flow_id_for_state`）。
    flow_id: String,
    /// 了结时报给发起方；被丢掉（顶掉、取消、清空）时等的一端收到关闭。
    done: Option<FlowNotifier>,
    /// 丢掉即关回环监听：flow 被消费、顶掉、取消或清空时，监听端口随之释放。
    _listener_guard: Option<tokio::sync::oneshot::Sender<()>>,
    /// `https_relay`：没有本机回调可粘，`_listener_guard` 丢掉即停轮询。
    relay: bool,
}

pub struct PluginOAuthBroker {
    store: Arc<dyn PluginOAuthStore>,
    account_scope: Arc<AccountScope>,
    transport: Arc<dyn OAuthTransport>,
    slot_locks: Mutex<HashMap<OAuthSlotKey, Arc<Mutex<()>>>>,
    backoffs: StdMutex<HashMap<OAuthSlotKey, BackoffState>>,
    pending: Mutex<HashMap<String, PendingOAuthFlow>>,
    scope_generation: std::sync::atomic::AtomicU64,
    relay: relay::RelaySlot,
}

mod authorize;
mod flows;
mod helpers;
mod relay;
pub mod service;
mod session;
mod slots;
mod store;
mod transport;

use helpers::*;
use store::KeyringPluginOAuthStore;
pub use transport::ReqwestOAuthTransport;

pub use flows::PluginFlowBegun;

#[cfg(test)]
mod flows_tests;
#[cfg(test)]
mod tests;
