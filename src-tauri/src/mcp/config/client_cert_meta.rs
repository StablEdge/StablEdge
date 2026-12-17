//! 远程 mTLS 客户端证书的配置面（§8.3.2）：固定键、草稿校验、「密钥」页保存一行、
//! 「密钥」页与确认卡上的展示（只给文件名，不含目录）。读文件与 PEM 检查在 [`super::client_cert`]。

use super::super::codes::{McpError, McpResult};
use super::super::constants_client_cert::{
    CLIENT_CERT_KEY, CLIENT_CERT_NAME_SEPARATOR, DANGER_REMOTE_CLIENT_CERT, SHA256_HEX_LEN,
};
use super::super::types::{
    McpCredentialInput, McpCredentialKind, McpCredentialMeta, McpCredentialSource, McpDangerHit,
    McpSecretStatus, McpServerDraft,
};
use super::super::types_credentials::McpClientCertRef;
use super::client_cert::{cert_ref, file_name, non_empty};
use super::remote::is_remote_transport;
use std::path::Path;

/// 凭据元数据里客户端证书只能落在固定键上。
pub fn fits(key: &str) -> bool {
    key == CLIENT_CERT_KEY
}

/// 新增客户端证书行的对外键：只有远程传输有。
pub fn key_for_new(transport: &str) -> Option<String> {
    is_remote_transport(transport).then(|| CLIENT_CERT_KEY.to_owned())
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == SHA256_HEX_LEN && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_absolute(path: &str) -> bool {
    Path::new(path).is_absolute()
}

/// 草稿校验：客户端证书只用于远程；引用字段完整（绝对路径、哈希成对）；固定键不挪作他用。
pub fn validate(draft: &McpServerDraft) -> Result<(), String> {
    let remote = is_remote_transport(&draft.transport);
    if let Some(cert) = &draft.client_cert {
        if !remote {
            return Err("client certificates are only for remote servers".into());
        }
        let well_formed = is_absolute(&cert.cert_path)
            && is_sha256_hex(&cert.cert_sha256)
            && cert.key_path.is_some() == cert.key_sha256.is_some()
            && cert.key_path.as_deref().is_none_or(is_absolute)
            && cert.key_sha256.as_deref().is_none_or(is_sha256_hex);
        if !well_formed {
            return Err("client certificate reference is malformed".into());
        }
    }
    // 本地服务器可能真有叫 CLIENT_CERT 的环境变量密钥，所以只在远程上保留这个键。
    let Some(meta) = draft.credentials.get(CLIENT_CERT_KEY) else {
        return Ok(());
    };
    let is_cert = meta.kind == McpCredentialKind::ClientCert;
    if is_cert && !remote {
        Err("client certificates are only for remote servers".into())
    } else if remote && !is_cert {
        Err(format!(
            "`{CLIENT_CERT_KEY}` is reserved for remote client certificates"
        ))
    } else {
        Ok(())
    }
}

/// 「密钥」页保存客户端证书行：填了 `certPath` 就重新读文件生成引用；没填则保留已保存的引用。
pub fn apply_row(
    draft: &mut McpServerDraft,
    row: &McpCredentialInput,
    now_ms: i64,
) -> McpResult<()> {
    let key_ok = row.key.as_deref().is_none_or(fits);
    let has_value = non_empty(row.value.as_deref()).is_some();
    if !is_remote_transport(&draft.transport) || !key_ok || has_value {
        return Err(McpError::config(
            "client certificates are file paths on remote servers",
        ));
    }
    let previous = draft
        .credentials
        .get(CLIENT_CERT_KEY)
        .and_then(|meta| meta.updated_at_ms);
    let updated_at_ms = match non_empty(row.cert_path.as_deref()) {
        Some(path) => {
            draft.client_cert = Some(cert_ref(path, row.key_path.as_deref())?);
            Some(now_ms)
        }
        None if draft.client_cert.is_some() => previous,
        None => return Err(McpError::config("choose a client certificate file")),
    };
    draft.credentials.insert(
        CLIENT_CERT_KEY.to_owned(),
        McpCredentialMeta {
            kind: McpCredentialKind::ClientCert,
            source: McpCredentialSource::File,
            updated_at_ms,
        },
    );
    Ok(())
}

/// 删除客户端证书条目：引用与元数据一起清掉（钥匙串里本来就没有它）。
pub fn remove(draft: &mut McpServerDraft) {
    draft.client_cert = None;
    draft.credentials.remove(CLIENT_CERT_KEY);
}

/// 展示名：证书文件名（另有私钥文件时再接上它的文件名），不含目录。
pub fn display_name(cert: &McpClientCertRef) -> String {
    match &cert.key_path {
        Some(key) => format!(
            "{}{CLIENT_CERT_NAME_SEPARATOR}{}",
            file_name(&cert.cert_path),
            file_name(key)
        ),
        None => file_name(&cert.cert_path),
    }
}

/// 「密钥」页的一行：值不在钥匙串，`set` 表示已选好文件。
pub fn status_row(draft: &McpServerDraft) -> Option<McpSecretStatus> {
    let cert = draft.client_cert.as_ref()?;
    Some(McpSecretStatus {
        key: CLIENT_CERT_KEY.to_owned(),
        name: display_name(cert),
        kind: McpCredentialKind::ClientCert,
        source: McpCredentialSource::File,
        set: true,
        updated_at_ms: draft
            .credentials
            .get(CLIENT_CERT_KEY)
            .and_then(|meta| meta.updated_at_ms),
    })
}

/// 确认卡风险项：连接时会出示本机客户端证书。
pub fn danger(draft: &McpServerDraft) -> Option<McpDangerHit> {
    draft.client_cert.as_ref().map(|cert| McpDangerHit {
        kind: DANGER_REMOTE_CLIENT_CERT.to_owned(),
        detail: display_name(cert),
    })
}
