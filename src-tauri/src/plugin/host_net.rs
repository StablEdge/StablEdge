use crate::commands::error::SerializableError;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use super::manifest::PluginCredentialLocation;

/// 域名解析器 `HostLookup` 也给出口中继 `net.upstream`（`sidecar::upstream::pin`）用。
pub(crate) mod address_policy;
mod fetch;
#[cfg(test)]
pub(crate) use address_policy::LookupResult;
pub use address_policy::NetTargetPolicy;
pub(crate) use address_policy::{resolve_target_with, system_lookup, HostLookup};
#[cfg(test)]
use fetch::decode_request_body;
pub use fetch::fetch_with_credentials;

/// 解码后的请求体上限。本机/局域网上传一张稍大的图经常超过 10 MiB。
pub const MAX_REQUEST_BODY_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_RESPONSE_BODY_BYTES: u64 = 32 * 1024 * 1024;
/// `params_json` 上限，按 32 MiB 二进制的标准 Base64 膨胀预留余量。
pub const MAX_FETCH_PARAMS_JSON_BYTES: usize = 48 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 120_000;
const ALLOWED_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
pub const SERVICE_ID: &str = "host.net_fetch";
pub const METHOD_FETCH: &str = "fetch";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HostNetResponseType {
    #[default]
    Text,
    Json,
    Base64,
    Blob,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostNetFetchRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub body: Option<String>,
    /// `utf8`（默认）原样发送；`base64` / `binary_base64` 先解码再按字节发出。
    #[serde(default)]
    pub body_encoding: Option<String>,
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub response_type: HostNetResponseType,
    pub max_bytes: Option<u64>,
}

pub struct HostNetCredentialInjection {
    pub location: PluginCredentialLocation,
    pub name: String,
    pub prefix: String,
    pub secret: String,
}

#[derive(Debug, Serialize)]
struct HostNetFetchResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    #[serde(flatten)]
    pub body: HostNetResponseBody,
}

#[derive(Debug, Serialize)]
#[serde(tag = "body_type", rename_all = "snake_case")]
enum HostNetResponseBody {
    Text {
        body: String,
    },
    Json {
        body: serde_json::Value,
    },
    Base64 {
        body: String,
    },
    BlobRef {
        blob: super::workspace::PluginWorkspaceBlobRef,
    },
    #[serde(rename = "blob_ref")]
    WorkerBlobRef {
        blob: super::workspace::PluginWorkerBlobRef,
    },
}

#[derive(Debug)]
pub struct HostNetFetchedResponse {
    status: u16,
    headers: BTreeMap<String, String>,
    bytes: Vec<u8>,
    response_type: HostNetResponseType,
}

impl HostNetFetchedResponse {
    pub fn status(&self) -> u16 {
        self.status
    }

    pub fn response_type(&self) -> HostNetResponseType {
        self.response_type
    }

    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn content_type(&self) -> Option<&str> {
        self.headers
            .get("content-type")
            .and_then(|value| value.split(';').next())
            .map(str::trim)
            .filter(|value| !value.is_empty())
    }

    pub fn serialize_inline(self) -> Result<String, SerializableError> {
        let body = match self.response_type {
            HostNetResponseType::Text => {
                let body = String::from_utf8(self.bytes).map_err(|_| {
                    SerializableError::new(
                        super::codes::PLUGIN_HOST_NET_RESPONSE_NOT_TEXT,
                        "Response body is not valid UTF-8 text; request base64 or blob explicitly",
                    )
                })?;
                HostNetResponseBody::Text { body }
            }
            HostNetResponseType::Json => {
                let body = serde_json::from_slice(&self.bytes).map_err(|_| {
                    SerializableError::new(
                        super::codes::PLUGIN_HOST_NET_JSON_INVALID,
                        "Response body is not valid JSON",
                    )
                })?;
                HostNetResponseBody::Json { body }
            }
            HostNetResponseType::Base64 => HostNetResponseBody::Base64 {
                body: base64::engine::general_purpose::STANDARD.encode(self.bytes),
            },
            HostNetResponseType::Blob => {
                return Err(SerializableError::new(
                    super::codes::PLUGIN_HOST_NET_BLOB_UNAVAILABLE,
                    "Blob response requires an active Plugin Workspace instance",
                ));
            }
        };
        serialize_response(self.status, self.headers, body)
    }

    pub fn serialize_blob(
        self,
        blob: super::workspace::PluginWorkspaceBlobRef,
    ) -> Result<String, SerializableError> {
        serialize_response(
            self.status,
            self.headers,
            HostNetResponseBody::BlobRef { blob },
        )
    }

    pub fn serialize_worker_blob(
        self,
        blob: super::workspace::PluginWorkerBlobRef,
    ) -> Result<String, SerializableError> {
        serialize_response(
            self.status,
            self.headers,
            HostNetResponseBody::WorkerBlobRef { blob },
        )
    }
}

fn default_method() -> String {
    "GET".to_owned()
}

pub async fn fetch(
    params_json: &str,
    policy: NetTargetPolicy,
) -> Result<HostNetFetchedResponse, SerializableError> {
    fetch_with_credentials(params_json, Vec::new(), policy).await
}

/// 插件 UI（Host 面）的 `net.local` 判定：必须在清单里以 `worker: "host"` 声明，
/// 且当前授权未被撤销。
pub fn host_surface_policy(
    registry: &super::registry::PluginRegistry,
    manifest: &super::manifest::PluginManifest,
) -> rusqlite::Result<NetTargetPolicy> {
    let permission = super::host_permissions::HOST_PERMISSION_NET_LOCAL;
    if super::host_permissions::declaration(manifest, permission).is_none() {
        return Ok(NetTargetPolicy::default());
    }
    registry
        .host_permission_granted(&manifest.plugin_id, permission)
        .map(NetTargetPolicy::from_local_grant)
}

/// URL 主机是否为本机 / 私网 / 元数据等非公网目标（字面量 IP 与本机主机名，不查 DNS）。
///
/// 供插件网页窗口（`plugin::window::web`）复用同一套地址分类；本函数只包一层，
/// 不改变 `host.net_fetch` 的任何判定。
pub(crate) fn is_non_public_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(name) => address_policy::is_local_hostname(name),
        url::Host::Ipv4(ip) => {
            address_policy::classify_ip(std::net::IpAddr::V4(*ip))
                != address_policy::AddressClass::Public
        }
        url::Host::Ipv6(ip) => {
            address_policy::classify_ip(std::net::IpAddr::V6(*ip))
                != address_policy::AddressClass::Public
        }
    }
}

fn invalid_request(message: impl Into<String>) -> SerializableError {
    SerializableError::new(super::codes::PLUGIN_HOST_NET_INVALID_REQUEST, message)
}

fn request_too_large() -> SerializableError {
    SerializableError::new(
        super::codes::PLUGIN_HOST_NET_REQUEST_TOO_LARGE,
        format!("Request body exceeds the {MAX_REQUEST_BODY_BYTES}-byte limit"),
    )
}

fn response_too_large(max_bytes: u64) -> SerializableError {
    SerializableError::new(
        super::codes::PLUGIN_HOST_NET_RESPONSE_TOO_LARGE,
        format!("Response body exceeds the {max_bytes}-byte limit"),
    )
}

fn serialize_response(
    status: u16,
    headers: BTreeMap<String, String>,
    body: HostNetResponseBody,
) -> Result<String, SerializableError> {
    serde_json::to_string(&HostNetFetchResponse {
        status,
        headers,
        body,
    })
    .map_err(internal_error)
}

fn internal_error(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(super::codes::PLUGIN_HOST_NET_FAILED, error.to_string())
}

#[cfg(test)]
mod address_policy_fetch_tests;
#[cfg(test)]
mod address_policy_tests;
#[cfg(test)]
mod tests;
