//! 连接时装配 mTLS 客户端身份（§8.3.2）：重读证书 / 私钥文件、核对保存时的 SHA-256、交给 reqwest。
//! Streamable HTTP 与旧 HTTP+SSE 都经 [`super::http_client::build_client`] 走到这里。
//!
//! 拼好的 PEM 在 [`PemBytes`] 里，`Identity::from_pem` 解析后随作用域结束清零；reqwest 内部的
//! `PrivateKeyDer` 在 `Client::build` 时移交 rustls，生命周期由它管理。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_CLIENT_CERT_INVALID};
use super::super::config::client_cert::{file_name, verified_pem};
use super::super::types_credentials::McpClientCertRef;
use reqwest013::{ClientBuilder, Identity};

fn invalid(cert: &McpClientCertRef, why: &str) -> McpError {
    McpError::new(
        LOCAL_MCP_CLIENT_CERT_INVALID,
        format!("client certificate `{}` {why}", file_name(&cert.cert_path)),
    )
}

/// 读出并核对后的客户端身份。reqwest 的错误文本可能带解析细节，不往外传，只给稳定码与文件名。
pub fn identity(cert: &McpClientCertRef) -> McpResult<Identity> {
    let pem = verified_pem(cert)?;
    Identity::from_pem(pem.as_slice())
        .map_err(|_| invalid(cert, "could not be loaded as a PEM identity"))
}

/// 有证书时给 builder 装上身份。
pub fn apply(builder: ClientBuilder, cert: Option<&McpClientCertRef>) -> McpResult<ClientBuilder> {
    match cert {
        Some(cert) => Ok(builder.identity(identity(cert)?)),
        None => Ok(builder),
    }
}

/// `Client::build` 失败时的错误：带证书时多半是证书与私钥不配对（rustls 在这一步比对公钥）。
pub fn build_error(cert: Option<&McpClientCertRef>) -> Option<McpError> {
    cert.map(|cert| invalid(cert, "does not match its private key"))
}
