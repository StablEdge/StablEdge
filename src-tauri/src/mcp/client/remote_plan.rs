//! 远程连接计划（§8.3）：URL 过出站档案、请求头值插值（`${secret:…}` 从钥匙串取）。
//! 只在宿主内存里拼请求头；值进打码器，不写日志、不回传 sidecar。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_CONFIG_INVALID};
use super::super::config::client_cert::file_name;
use super::super::config::interpolate::{expand, Expanded, VarSource};
use super::super::config::remote::check_url;
use super::super::constants_credentials::{AUTHORIZATION_HEADER, BEARER_SCHEME};
use super::super::constants_remote::URL_QUERY_MASK_NAME;
use super::super::constants_text::TRANSPORT_SSE;
use super::super::types::McpServerDraft;
use super::super::types_credentials::McpClientCertRef;
use super::launch::LaunchPlan;
use crate::security::secret_env::SecretValue;

/// `SecretValue` 不实现 `PartialEq`，所以只派生 Debug / Clone；`Debug` 不打印请求头值。
#[derive(Clone)]
pub struct RemotePlan {
    pub url: url::Url,
    /// 配置显式写了旧 HTTP+SSE（`transport: "sse"`）：直接走旧传输，不先试 Streamable HTTP。
    pub legacy_sse: bool,
    /// (小写头名, 展开后的值)。
    pub headers: Vec<(String, String)>,
    pub no_system_proxy: bool,
    pub allow_private_network: bool,
    /// 请求头值、URL 查询参数值：错误文本与日志打码用。
    pub secrets: Vec<SecretValue>,
    pub warnings: Vec<String>,
    /// mTLS 客户端证书引用；文件在建 Client 时才读并核对哈希。
    pub client_cert: Option<McpClientCertRef>,
    /// 只给冷烟用：信任临时 CA 签发的本机 HTTPS 夹具证书。
    #[cfg(test)]
    pub extra_roots: Vec<reqwest013::Certificate>,
}

impl std::fmt::Debug for RemotePlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.headers.iter().map(|(name, _)| name.as_str()).collect();
        f.debug_struct("RemotePlan")
            .field("url", &self.url.as_str())
            .field("legacy_sse", &self.legacy_sse)
            .field("headers", &names)
            .field("no_system_proxy", &self.no_system_proxy)
            .field("allow_private_network", &self.allow_private_network)
            .field(
                "client_cert",
                &self.client_cert.as_ref().map(|c| file_name(&c.cert_path)),
            )
            .finish_non_exhaustive()
    }
}

/// 启动目标：stdio 子进程或远程 HTTP。
#[derive(Debug, Clone)]
pub enum LaunchTarget {
    Stdio(LaunchPlan),
    Remote(RemotePlan),
}

/// 值里 `<scheme> <credential>` 形式（Bearer / Basic / Token）的凭据部分也单独打码，
/// 服务器回显裸 token 时同样遮住。
fn mask_parts(name: &str, value: &str, out: &mut Vec<SecretValue>) {
    out.push(SecretValue {
        name: name.to_owned(),
        value: value.to_owned(),
    });
    if let Some((_, credential)) = value.trim().split_once(' ') {
        out.push(SecretValue {
            name: name.to_owned(),
            value: credential.trim().to_owned(),
        });
    }
}

pub fn plan_remote(draft: &McpServerDraft, source: &dyn VarSource) -> McpResult<RemotePlan> {
    let url = check_url(draft)?;
    let mut plan = RemotePlan {
        url,
        legacy_sse: draft.transport == TRANSPORT_SSE,
        headers: Vec::new(),
        no_system_proxy: draft.no_system_proxy,
        allow_private_network: draft.allow_private_network,
        secrets: Vec::new(),
        warnings: Vec::new(),
        client_cert: draft.client_cert.clone(),
        #[cfg(test)]
        extra_roots: test_roots::current(),
    };
    for (_, value) in plan.url.query_pairs() {
        if !value.is_empty() {
            plan.secrets.push(SecretValue {
                name: URL_QUERY_MASK_NAME.to_owned(),
                value: value.into_owned(),
            });
        }
    }
    for (name, raw) in &draft.headers {
        let Expanded {
            value,
            warnings,
            secrets,
        } = expand(raw, source).map_err(|e| {
            McpError::new(LOCAL_MCP_CONFIG_INVALID, format!("header `{name}`: {e}"))
        })?;
        plan.warnings.extend(warnings);
        for (secret_name, secret_value) in secrets {
            mask_parts(&secret_name, &secret_value, &mut plan.secrets);
        }
        let lower = name.trim().to_ascii_lowercase();
        mask_parts(&lower, &value, &mut plan.secrets);
        plan.headers.push((lower, value));
    }
    Ok(plan)
}

/// OAuth 发现 / 注册 / 换令牌用的计划：同一 URL 与出站开关，**不带**配置里的请求头（不把别的
/// 凭据发给授权服务器）；`with_cert` 只在请求 MCP 服务器本身（探测 401、取受保护资源元数据）时为真。
pub fn oauth_plan(draft: &McpServerDraft, with_cert: bool) -> McpResult<RemotePlan> {
    Ok(RemotePlan {
        url: check_url(draft)?,
        legacy_sse: draft.transport == TRANSPORT_SSE,
        headers: Vec::new(),
        no_system_proxy: draft.no_system_proxy,
        allow_private_network: draft.allow_private_network,
        secrets: Vec::new(),
        warnings: Vec::new(),
        client_cert: draft.client_cert.clone().filter(|_| with_cert),
        #[cfg(test)]
        extra_roots: test_roots::current(),
    })
}

impl RemotePlan {
    /// 注入 OAuth 访问令牌：替换掉已有的 `authorization` 头，令牌进打码器。
    pub fn set_bearer(&mut self, access_token: &str) {
        let value = format!("{BEARER_SCHEME}{access_token}");
        self.headers
            .retain(|(name, _)| !name.eq_ignore_ascii_case(AUTHORIZATION_HEADER));
        mask_parts(OAUTH_BEARER_MASK_NAME, &value, &mut self.secrets);
        self.headers
            .push((AUTHORIZATION_HEADER.to_ascii_lowercase(), value));
    }
}

/// OAuth 访问令牌进打码器时的占位名。
const OAUTH_BEARER_MASK_NAME: &str = "OAUTH_ACCESS_TOKEN";

/// 冷烟经服务层连接，拿不到计划本身：用进程级列表把临时 CA 传进 `plan_remote`。
/// 只影响 https 夹具（多信任一个根证书），其他用例并发跑也不受影响。
#[cfg(test)]
pub mod test_roots {
    use std::sync::Mutex;

    static ROOTS: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

    pub fn trust_pem(pem: &[u8]) {
        ROOTS.lock().unwrap().push(pem.to_vec());
    }

    pub fn current() -> Vec<reqwest013::Certificate> {
        ROOTS
            .lock()
            .unwrap()
            .iter()
            .filter_map(|pem| reqwest013::Certificate::from_pem(pem).ok())
            .collect()
    }
}

/// 单测用的计划：`https://mcp.example.com/mcp`，关闭系统代理。
#[cfg(test)]
pub fn test_plan(headers: &[(&str, &str)]) -> RemotePlan {
    RemotePlan {
        url: url::Url::parse("https://mcp.example.com/mcp").unwrap(),
        legacy_sse: false,
        headers: headers
            .iter()
            .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
            .collect(),
        no_system_proxy: true,
        allow_private_network: false,
        secrets: Vec::new(),
        warnings: Vec::new(),
        client_cert: None,
        extra_roots: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    struct Vars;
    impl VarSource for Vars {
        fn host_env(&self, _: &str) -> Option<String> {
            None
        }
        fn secret(&self, name: &str) -> Option<String> {
            (name == "mcp/api/header:authorization").then(|| "Bearer tok-12345".to_owned())
        }
        fn user_home(&self) -> Option<String> {
            None
        }
        fn workspace_folder(&self) -> Option<&Path> {
            None
        }
    }

    #[test]
    fn headers_expand_from_keyring_and_are_masked() {
        let mut draft = McpServerDraft::named("api");
        draft.transport = "http".into();
        draft.url = Some("https://mcp.example.com/mcp?key=qwerty".into());
        draft.headers.insert(
            "Authorization".into(),
            "${secret:mcp/api/header:authorization}".into(),
        );
        let plan = plan_remote(&draft, &Vars).unwrap();
        assert!(!plan.legacy_sse);
        assert_eq!(
            plan.headers,
            vec![("authorization".to_owned(), "Bearer tok-12345".to_owned())]
        );
        let masker = crate::security::secret_env::mask::Masker::new(&plan.secrets);
        let echoed = masker.apply("401: token tok-12345 rejected; Bearer tok-12345; key=qwerty");
        assert!(!echoed.contains("tok-12345"), "{echoed}");
        assert!(!echoed.contains("qwerty"), "{echoed}");
        assert!(!format!("{plan:?}").contains("tok-12345"));
    }

    #[test]
    fn bearer_injection_replaces_authorization_and_is_masked() {
        let mut plan = test_plan(&[("authorization", "Bearer stale"), ("x-other", "1")]);
        plan.set_bearer("oauth-at-777");
        plan.set_bearer("oauth-at-888");
        let auth: Vec<&(String, String)> = plan
            .headers
            .iter()
            .filter(|(name, _)| name == "authorization")
            .collect();
        assert_eq!(auth.len(), 1);
        assert_eq!(auth[0].1, "Bearer oauth-at-888");
        assert!(plan.headers.iter().any(|(name, _)| name == "x-other"));
        let masker = crate::security::secret_env::mask::Masker::new(&plan.secrets);
        let echoed = masker.apply("bad token oauth-at-888 / oauth-at-777");
        assert!(!echoed.contains("oauth-at-"), "{echoed}");
        assert!(!format!("{plan:?}").contains("oauth-at"));
    }

    #[test]
    fn oauth_plan_drops_configured_headers() {
        let mut draft = McpServerDraft::named("api");
        draft.transport = "http".into();
        draft.url = Some("https://mcp.example.com/mcp".into());
        draft
            .headers
            .insert("X-Key".into(), "${secret:nope}".into());
        let plan = oauth_plan(&draft, false).unwrap();
        assert!(plan.headers.is_empty());
        assert!(plan.client_cert.is_none());
    }

    #[test]
    fn explicit_sse_transport_marks_the_plan_legacy() {
        let mut draft = McpServerDraft::named("old");
        draft.transport = TRANSPORT_SSE.into();
        draft.url = Some("https://mcp.example.com/sse".into());
        assert!(plan_remote(&draft, &Vars).unwrap().legacy_sse);
    }

    #[test]
    fn missing_secret_fails_without_value() {
        let mut draft = McpServerDraft::named("api");
        draft.transport = "http".into();
        draft.url = Some("https://mcp.example.com/mcp".into());
        draft
            .headers
            .insert("X-Key".into(), "${secret:nope}".into());
        let error = plan_remote(&draft, &Vars).unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID);
    }
}
