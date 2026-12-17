//! 启动指纹（§10.3）：`SHA-256(规范化 JSON)`，只覆盖会改变「运行的是什么」的字段。
//!
//! 不计入：超时、工具开关、审批方式、描述、密钥值（引用原文计入，展开后的值不计入）。

use super::super::constants_client_cert::FINGERPRINT_FIELD_CLIENT_CERT;
use super::super::constants_oauth::FINGERPRINT_FIELD_OAUTH;
use super::super::constants_text::TRANSPORT_STDIO;
use super::super::types::McpServerDraft;
use super::secret_like::is_credential_name;
use serde_json::json;
use std::path::Path;

/// 可执行文件的元数据（不读内容）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ExecutableStamp {
    pub path: String,
    pub size: u64,
    pub modified_ms: i64,
}

impl ExecutableStamp {
    pub fn of(path: &Path) -> Self {
        let meta = std::fs::metadata(path).ok();
        Self {
            path: path.to_string_lossy().into_owned(),
            size: meta
                .as_ref()
                .map(std::fs::Metadata::len)
                .unwrap_or_default(),
            modified_ms: meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|d| i64::try_from(d.as_millis()).ok())
                .unwrap_or_default(),
        }
    }
}

/// `executable`：解析后的可执行文件；解析失败时为 `None`（指纹仍按原始命令计算）。
pub fn launch_fingerprint(draft: &McpServerDraft, executable: Option<&ExecutableStamp>) -> String {
    let env: serde_json::Map<String, serde_json::Value> = draft
        .env
        .iter()
        .map(|(key, value)| {
            let shown = if is_credential_name(key) {
                serde_json::Value::Null
            } else {
                serde_json::Value::String(value.clone())
            };
            (key.clone(), shown)
        })
        .collect();
    let canonical = if draft.transport == TRANSPORT_STDIO {
        json!({
            "transport": draft.transport,
            "command": draft.command,
            "executable": executable.map(|e| json!({
                "path": e.path, "size": e.size, "modifiedMs": e.modified_ms
            })),
            "args": draft.args,
            "cwd": draft.cwd,
            "env": env,
            "envFile": draft.env_file,
            "tier": draft.tier,
        })
    } else {
        // 请求头只计头名集合（大小写不敏感），值是密钥引用，不计入。
        let headers: std::collections::BTreeSet<String> = draft
            .headers
            .keys()
            .map(|name| name.trim().to_ascii_lowercase())
            .collect();
        let mut remote = json!({
            "transport": draft.transport,
            "url": draft.url.as_deref().map(normalize_url),
            "headers": headers,
            "tier": draft.tier,
            "noSystemProxy": draft.no_system_proxy,
            "allowPrivateNetwork": draft.allow_private_network,
        });
        // 客户端证书：路径与保存时的 SHA-256 都计入，换证书就要重新信任。没有证书时不写这个键，
        // 已信任的远程服务器升级后指纹不变。
        if let Some(cert) = &draft.client_cert {
            remote[FINGERPRINT_FIELD_CLIENT_CERT] = json!(cert);
        }
        // OAuth 配置（scope / resource）变了要重新信任；没声明时不写这个键。
        if let Some(oauth) = &draft.oauth {
            remote[FINGERPRINT_FIELD_OAUTH] = json!(oauth);
        }
        remote
    };
    let bytes =
        serde_jcs::to_vec(&canonical).unwrap_or_else(|_| canonical.to_string().into_bytes());
    super::super::sha256_hex(&bytes)
}

/// 小写 scheme / host、去默认端口、去 fragment；解析失败原样返回。
pub fn normalize_url(raw: &str) -> String {
    match url::Url::parse(raw.trim()) {
        Ok(mut url) => {
            url.set_fragment(None);
            url.to_string()
        }
        Err(_) => raw.trim().to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft() -> McpServerDraft {
        let mut draft = McpServerDraft::named("everything");
        draft.command = Some("npx".into());
        draft.args = vec!["-y".into(), "pkg@1".into()];
        draft.env.insert("LOG_LEVEL".into(), "info".into());
        draft
            .env
            .insert("API_KEY".into(), "${secret:mcp/everything/API_KEY}".into());
        draft
    }

    #[test]
    fn fingerprint_ignores_non_launch_fields() {
        let stamp = ExecutableStamp {
            path: "C:/npx.cmd".into(),
            size: 10,
            modified_ms: 1,
        };
        let base = launch_fingerprint(&draft(), Some(&stamp));
        let mut other = draft();
        other.tool_timeout_sec = 5;
        other.disabled_tools = vec!["x".into()];
        other.approval = "writes".into();
        other.description = Some("d".into());
        other.env.insert("API_KEY".into(), "${secret:OTHER}".into());
        assert_eq!(base, launch_fingerprint(&other, Some(&stamp)));
    }

    #[test]
    fn fingerprint_tracks_launch_fields() {
        let stamp = ExecutableStamp {
            path: "C:/npx.cmd".into(),
            size: 10,
            modified_ms: 1,
        };
        let base = launch_fingerprint(&draft(), Some(&stamp));
        let mut args = draft();
        args.args.push("--x".into());
        assert_ne!(base, launch_fingerprint(&args, Some(&stamp)));
        let mut env = draft();
        env.env.insert("LOG_LEVEL".into(), "debug".into());
        assert_ne!(base, launch_fingerprint(&env, Some(&stamp)));
        let mut env_key = draft();
        env_key.env.insert("NEW".into(), "1".into());
        assert_ne!(base, launch_fingerprint(&env_key, Some(&stamp)));
        let touched = ExecutableStamp {
            modified_ms: 2,
            ..stamp.clone()
        };
        assert_ne!(base, launch_fingerprint(&draft(), Some(&touched)));
        let mut tier = draft();
        tier.tier = "sandbox".into();
        assert_ne!(base, launch_fingerprint(&tier, Some(&stamp)));
    }

    fn remote() -> McpServerDraft {
        let mut draft = McpServerDraft::named("api");
        draft.transport = "http".into();
        draft.url = Some("https://mcp.example.com/mcp".into());
        draft.headers.insert(
            "Authorization".into(),
            "${secret:mcp/api/header:authorization}".into(),
        );
        draft
    }

    #[test]
    fn remote_fingerprint_tracks_url_headers_tier_proxy_and_private_network() {
        let base = launch_fingerprint(&remote(), None);
        let mut same = remote();
        same.url = Some("HTTPS://MCP.example.com:443/mcp#frag".into());
        same.headers.insert(
            "Authorization".into(),
            "${secret:mcp/api/header:other}".into(),
        );
        same.tool_timeout_sec = 9;
        assert_eq!(base, launch_fingerprint(&same, None));

        let mut url = remote();
        url.url = Some("https://mcp.example.com/mcp?x=1".into());
        assert_ne!(base, launch_fingerprint(&url, None));
        let mut header = remote();
        header
            .headers
            .insert("X-Tenant".into(), "${secret:t}".into());
        assert_ne!(base, launch_fingerprint(&header, None));
        let mut proxy = remote();
        proxy.no_system_proxy = true;
        assert_ne!(base, launch_fingerprint(&proxy, None));
        let mut private = remote();
        private.allow_private_network = true;
        assert_ne!(base, launch_fingerprint(&private, None));
        let mut tier = remote();
        tier.tier = "sandbox".into();
        assert_ne!(base, launch_fingerprint(&tier, None));
    }

    #[test]
    fn remote_fingerprint_tracks_client_cert_path_and_hash() {
        use crate::mcp::types_credentials::McpClientCertRef;
        let base = launch_fingerprint(&remote(), None);
        let cert = McpClientCertRef {
            cert_path: "C:/certs/client.pem".into(),
            cert_sha256: "a".repeat(64),
            key_path: None,
            key_sha256: None,
        };
        let mut with_cert = remote();
        with_cert.client_cert = Some(cert.clone());
        let first = launch_fingerprint(&with_cert, None);
        assert_ne!(base, first);
        let mut moved = with_cert.clone();
        moved.client_cert = Some(McpClientCertRef {
            cert_path: "C:/certs/other.pem".into(),
            ..cert.clone()
        });
        assert_ne!(first, launch_fingerprint(&moved, None));
        let mut rehashed = with_cert;
        rehashed.client_cert = Some(McpClientCertRef {
            cert_sha256: "b".repeat(64),
            ..cert
        });
        assert_ne!(first, launch_fingerprint(&rehashed, None));
    }

    #[test]
    fn remote_fingerprint_tracks_oauth_config_only_when_declared() {
        use crate::mcp::types_oauth::McpOAuthConfig;
        let base = launch_fingerprint(&remote(), None);
        let mut oauth = remote();
        oauth.oauth = Some(McpOAuthConfig::default());
        let declared = launch_fingerprint(&oauth, None);
        assert_ne!(base, declared);
        let mut scoped = oauth.clone();
        scoped.oauth = Some(McpOAuthConfig {
            scopes: vec!["read".into()],
            ..McpOAuthConfig::default()
        });
        assert_ne!(declared, launch_fingerprint(&scoped, None));
    }

    /// 显式 `sse` 与 `http` 是不同传输，指纹不同；自动回退只在连接内发生，不改草稿，也就不改指纹。
    #[test]
    fn explicit_sse_and_http_have_different_fingerprints() {
        let http = launch_fingerprint(&remote(), None);
        let mut sse = remote();
        sse.transport = "sse".into();
        assert_ne!(http, launch_fingerprint(&sse, None));
        assert_eq!(
            launch_fingerprint(&sse, None),
            launch_fingerprint(&sse, None)
        );
    }

    #[test]
    fn url_normalization() {
        assert_eq!(
            normalize_url("HTTPS://Example.COM:443/mcp#x"),
            "https://example.com/mcp"
        );
    }
}
