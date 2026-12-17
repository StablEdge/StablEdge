//! 远程 mTLS 客户端证书的文件面（§8.3.2）：读未加密 PEM，拒绝加密私钥 / PKCS#12 / DER；保存时生成
//! 配置里的引用（绝对路径 + SHA-256），连接时重读并核对哈希。配置面见 [`super::client_cert_meta`]。
//!
//! PEM 字节只放在 [`PemBytes`] 里，drop 时逐字节清零：私钥不进钥匙串、日志、错误文本与模型上下文。

use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_CLIENT_CERT_INVALID, LOCAL_MCP_CLIENT_CERT_UNREADABLE,
};
use super::super::constants_client_cert::{
    CLIENT_CERT_FILE_MAX_BYTES, PEM_BEGIN_MARKER, PEM_ENCRYPTED_MARKERS, PEM_JOIN_SEPARATOR,
};
use super::super::types_credentials::McpClientCertRef;
use std::path::Path;
use tokio_rustls::rustls::pki_types::pem::{PemObject, SectionKind};

/// 读进内存的 PEM 文件（可能含私钥）；drop 时清零。
pub struct PemBytes(Vec<u8>);

impl PemBytes {
    pub fn as_slice(&self) -> &[u8] {
        &self.0
    }

    /// 证书在前、私钥在后拼成一份（reqwest `Identity::from_pem` 取最后一个私钥）。
    /// 容量一次给足：扩容会把旧缓冲留在堆上而不清零。
    fn joined(self, other: Self) -> Self {
        let len = self.0.len() + PEM_JOIN_SEPARATOR.len() + other.0.len();
        let mut out = Vec::with_capacity(len);
        out.extend_from_slice(&self.0);
        out.extend_from_slice(PEM_JOIN_SEPARATOR);
        out.extend_from_slice(&other.0);
        Self(out)
    }
}

impl Drop for PemBytes {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

impl std::fmt::Debug for PemBytes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PemBytes(<redacted>)")
    }
}

/// 逐字节写零。对即将释放的内存，普通写入可能被编译器消除，volatile 写不会。
pub fn wipe(buf: &mut [u8]) {
    for byte in buf.iter_mut() {
        // SAFETY: `byte` 来自 `iter_mut`，是有效、对齐、独占的 `&mut u8`。
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
}

/// 路径的文件名部分（不含目录）；取不到时为空串。
pub fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(super) fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|v| !v.is_empty())
}

/// 错误文本只带文件名（不带目录，更不带内容）。
fn unreadable(path: &str, why: &str) -> McpError {
    McpError::new(
        LOCAL_MCP_CLIENT_CERT_UNREADABLE,
        format!("client certificate file `{}` {why}", file_name(path)),
    )
}

fn invalid(path: &str, why: &str) -> McpError {
    McpError::new(
        LOCAL_MCP_CLIENT_CERT_INVALID,
        format!("client certificate file `{}` {why}", file_name(path)),
    )
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/// 读文件：必须是绝对路径下的普通文件，且不超过上限。
pub fn read_pem(path: &str) -> McpResult<PemBytes> {
    let file = Path::new(path);
    if !file.is_absolute() {
        return Err(unreadable(path, "must be an absolute path"));
    }
    let meta = std::fs::metadata(file).map_err(|_| unreadable(path, "cannot be read"))?;
    if !meta.is_file() {
        return Err(unreadable(path, "is not a file"));
    }
    if meta.len() > CLIENT_CERT_FILE_MAX_BYTES {
        return Err(invalid(path, "is too large for a PEM certificate or key"));
    }
    std::fs::read(file)
        .map(PemBytes)
        .map_err(|_| unreadable(path, "cannot be read"))
}

/// PEM 里证书节与私钥节的个数。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PemCounts {
    pub certs: usize,
    pub keys: usize,
}

/// 只接受未加密 PEM 的证书 / 私钥节。加密私钥、PKCS#12 / DER 二进制、其他 PEM 节都拒绝：
/// reqwest 的 `Identity::from_pem` 遇到其他节只报笼统错误，这里先给出明确原因。
pub fn inspect(path: &str, pem: &PemBytes) -> McpResult<PemCounts> {
    let bytes = pem.as_slice();
    if PEM_ENCRYPTED_MARKERS
        .iter()
        .any(|marker| contains(bytes, marker))
    {
        return Err(invalid(
            path,
            "holds an encrypted private key; export it as an unencrypted PEM",
        ));
    }
    if !contains(bytes, PEM_BEGIN_MARKER) {
        return Err(invalid(
            path,
            "is not a PEM file (PKCS#12, DER and system certificate stores are not supported)",
        ));
    }
    let mut counts = PemCounts::default();
    for item in <(SectionKind, Vec<u8>)>::pem_slice_iter(bytes) {
        let (kind, mut der) = item.map_err(|_| invalid(path, "is not valid PEM"))?;
        wipe(&mut der);
        match kind {
            SectionKind::Certificate => counts.certs += 1,
            SectionKind::PrivateKey | SectionKind::RsaPrivateKey | SectionKind::EcPrivateKey => {
                counts.keys += 1
            }
            _ => {
                return Err(invalid(
                    path,
                    "holds PEM sections other than certificates and private keys",
                ))
            }
        }
    }
    Ok(counts)
}

/// 读出并检查后的证书（与可选私钥）：拼好的 PEM 与各文件的 SHA-256。
pub struct LoadedCert {
    pub pem: PemBytes,
    pub cert_sha256: String,
    pub key_sha256: Option<String>,
}

/// 证书文件至少一张证书；不另给私钥文件时它必须恰好含一个私钥，另给时证书文件里不能再有私钥、
/// 私钥文件恰好一个私钥（避免两个私钥时到底用哪个说不清）。
pub fn load(cert_path: &str, key_path: Option<&str>) -> McpResult<LoadedCert> {
    let cert = read_pem(cert_path)?;
    let cert_counts = inspect(cert_path, &cert)?;
    if cert_counts.certs == 0 {
        return Err(invalid(cert_path, "holds no certificate"));
    }
    let cert_sha256 = super::super::sha256_hex(cert.as_slice());
    let Some(key_path) = key_path else {
        if cert_counts.keys != 1 {
            return Err(invalid(
                cert_path,
                "must hold exactly one private key, or choose a separate key file",
            ));
        }
        return Ok(LoadedCert {
            pem: cert,
            cert_sha256,
            key_sha256: None,
        });
    };
    if cert_counts.keys != 0 {
        return Err(invalid(
            cert_path,
            "already holds a private key; do not choose a separate key file",
        ));
    }
    let key = read_pem(key_path)?;
    let key_counts = inspect(key_path, &key)?;
    if key_counts.keys != 1 || key_counts.certs != 0 {
        return Err(invalid(key_path, "must hold exactly one private key"));
    }
    Ok(LoadedCert {
        key_sha256: Some(super::super::sha256_hex(key.as_slice())),
        pem: cert.joined(key),
        cert_sha256,
    })
}

/// 保存时：读文件、检查、算哈希，生成配置里的引用。PEM 内容随即清零丢弃。
pub fn cert_ref(cert_path: &str, key_path: Option<&str>) -> McpResult<McpClientCertRef> {
    let cert_path = cert_path.trim();
    let key_path = non_empty(key_path);
    let loaded = load(cert_path, key_path)?;
    Ok(McpClientCertRef {
        cert_path: cert_path.to_owned(),
        cert_sha256: loaded.cert_sha256.clone(),
        key_path: key_path.map(str::to_owned),
        key_sha256: loaded.key_sha256.clone(),
    })
}

/// 连接时：重新读文件并核对保存时的 SHA-256，不一致就拒绝（文件被换过，需要重新保存）。
pub fn verified_pem(cert: &McpClientCertRef) -> McpResult<PemBytes> {
    let loaded = load(&cert.cert_path, cert.key_path.as_deref())?;
    if loaded.cert_sha256 != cert.cert_sha256 || loaded.key_sha256 != cert.key_sha256 {
        return Err(invalid(
            &cert.cert_path,
            "changed after it was saved; choose the certificate again in Secrets",
        ));
    }
    Ok(loaded.pem)
}

#[cfg(test)]
#[path = "client_cert_tests.rs"]
mod tests;
