//! 凭据元数据与视图 DTO（§11.1.1，camelCase，经 specta 导出给前端）。
//!
//! 元数据（类型、来源、更新时间）存在服务器配置的 `credentials` 字段里（`config_json`），
//! 值只在钥匙串。所有 DTO 都不带值。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 凭据类型。`ClientCert` 只用于远程传输的 mTLS 客户端证书（键固定为 `CLIENT_CERT`），
/// 配置里只记文件路径与 SHA-256，PEM 内容不进钥匙串。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialKind {
    /// `Authorization: Bearer <令牌>`：用户只填令牌，宿主补前缀。
    Bearer,
    /// 自定义请求头（含非 Bearer 的 `Authorization`）。
    Header,
    /// 名称像 API Key 的请求头或环境变量。
    ApiKey,
    /// 本地服务器的环境变量密钥。
    EnvSecret,
    /// 远程 mTLS 客户端证书（未加密 PEM 文件，可另带私钥文件）。
    ClientCert,
}

/// 凭据来源。`File` 只用于客户端证书；`Unknown` 只用于升级前（R1）没有元数据的旧条目。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialSource {
    /// 手动填写，存于系统钥匙串。
    Manual,
    /// 从配置导入，已移入系统钥匙串。
    Imported,
    /// 本机文件路径（客户端证书）。
    File,
    /// 升级前保存、没有元数据。
    Unknown,
}

/// 落在配置里的元数据（键是对外密钥键：环境变量 slot 或 `header:<小写头名>`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpCredentialMeta {
    pub kind: McpCredentialKind,
    pub source: McpCredentialSource,
    #[serde(default)]
    pub updated_at_ms: Option<i64>,
}

/// 「密钥」页 / 编辑表单的一条凭据：名称、类型、来源、是否已保存。绝不含值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpSecretStatus {
    /// 对外键（`API_KEY` / `header:authorization`），写入、删除都用它。
    pub key: String,
    /// 显示名：请求头取配置里的原始大小写，环境变量取变量名。
    pub name: String,
    pub kind: McpCredentialKind,
    pub source: McpCredentialSource,
    /// 钥匙串里是否已有值。
    pub set: bool,
    pub updated_at_ms: Option<i64>,
}

/// 「密钥」页保存的一行。`key` 为空表示新增（按 `name` 建引用）；`value` 为空表示不改值。
/// 客户端证书行不带 `value`，改填 `certPath`（可选 `keyPath`）：宿主读文件、校验并算 SHA-256。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpCredentialInput {
    #[serde(default)]
    pub key: Option<String>,
    pub name: String,
    pub kind: McpCredentialKind,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub cert_path: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
}

/// 远程 mTLS 客户端证书的引用（§8.3.2）：只存绝对路径与保存时文件内容的 SHA-256。
/// 私钥可以和证书在同一个 PEM 文件里（`key_path` 为空），也可以单独一个文件。
/// 路径与哈希都进启动指纹；连接时重新读文件，哈希不符就拒绝连接，要求重新保存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpClientCertRef {
    pub cert_path: String,
    pub cert_sha256: String,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub key_sha256: Option<String>,
}
