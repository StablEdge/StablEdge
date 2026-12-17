//! §5.15 `attachment + original` 在后端用 OSS 存储时返回 307 到短期签名 URL：
//! `https://<bucket>.<OSS endpoint 主机>/<key>?OSSAccessKeyId=…&Expires=…&Signature=…`（无 CDN）。
//!
//! 宿主关掉自动重定向，自己判一次：只跟随一跳、只放行 https、不带 userinfo、主机在白名单内。
//! 跟随时用不带任何凭据头的独立请求；签名 URL 含临时凭证，不写日志（只记 host）、不缓存、
//! 不回前端或 sidecar。
//!
//! 白名单（待后端确认域名清单，方案 §5-1；确认后只改本文件常量）：
//! - 默认：`<bucket>.oss-<region>.aliyuncs.com`（按标签匹配，含 `oss-accelerate`）；
//! - 部署覆盖：环境变量 [`REDIRECT_HOSTS_ENV`]（运行时优先，其次编译期注入同名变量），逗号分隔，
//!   每项是精确主机名或 `IP:端口` / `主机:端口`；配置非空时**替换**默认规则。

use super::codes;
use reqwest::Url;

/// 部署配置键：OSS 签名下载允许跳转的主机清单。
pub(crate) const REDIRECT_HOSTS_ENV: &str = "STABLEDGE_CLOUD_DRIVE_REDIRECT_HOSTS";
const REDIRECT_HOSTS_BUILD: Option<&str> = option_env!("STABLEDGE_CLOUD_DRIVE_REDIRECT_HOSTS");
const REDIRECT_HOSTS_SEPARATOR: char = ',';
const REDIRECT_SCHEME: &str = "https";
/// 默认规则：主机恰为 `<bucket>.<oss-endpoint>.aliyuncs.com` 四个标签。
const DEFAULT_OSS_ROOT_LABELS: [&str; 2] = ["aliyuncs", "com"];
const DEFAULT_OSS_ENDPOINT_PREFIX: &str = "oss-";
const DEFAULT_OSS_LABEL_COUNT: usize = 4;
const HOST_PORT_SEPARATOR: char = ':';

/// 签名下载跳转的放行规则。
#[derive(Debug, Clone, Default)]
pub(crate) struct RedirectPolicy {
    /// 部署覆盖的主机清单（小写）；为空时用默认 OSS 规则。
    hosts: Vec<String>,
    /// 仅测试：允许 http（本机 mock 服务没有 TLS）。
    allow_insecure: bool,
}

impl RedirectPolicy {
    /// 从部署配置读取；没配就用默认 OSS 规则。
    pub(crate) fn from_deployment() -> Self {
        let raw = std::env::var(REDIRECT_HOSTS_ENV)
            .ok()
            .or_else(|| REDIRECT_HOSTS_BUILD.map(str::to_string))
            .unwrap_or_default();
        Self::with_hosts(&raw)
    }

    pub(crate) fn with_hosts(raw: &str) -> Self {
        let hosts = raw
            .split(REDIRECT_HOSTS_SEPARATOR)
            .map(|item| item.trim().to_ascii_lowercase())
            .filter(|item| !item.is_empty())
            .collect();
        Self {
            hosts,
            allow_insecure: false,
        }
    }

    #[cfg(test)]
    pub(crate) fn insecure_for_tests(raw: &str) -> Self {
        Self {
            allow_insecure: true,
            ..Self::with_hosts(raw)
        }
    }

    /// 能否跟随到 `location`；不能时返回错误码（不安全协议与不在白名单分开报）。
    pub(crate) fn check(&self, location: &Url) -> Result<(), &'static str> {
        if location.scheme() != REDIRECT_SCHEME && !self.allow_insecure {
            return Err(codes::CLOUD_DRIVE_REDIRECT_INSECURE);
        }
        if !location.username().is_empty() || location.password().is_some() {
            return Err(codes::CLOUD_DRIVE_REDIRECT_BLOCKED);
        }
        let Some(host) = location.host_str().map(str::to_ascii_lowercase) else {
            return Err(codes::CLOUD_DRIVE_REDIRECT_BLOCKED);
        };
        let allowed = if self.hosts.is_empty() {
            is_default_oss_host(&host)
        } else {
            let with_port = location
                .port()
                .map(|port| format!("{host}{HOST_PORT_SEPARATOR}{port}"));
            self.hosts.iter().any(|entry| {
                if entry.contains(HOST_PORT_SEPARATOR) {
                    with_port.as_deref() == Some(entry.as_str())
                } else {
                    *entry == host
                }
            })
        };
        if allowed {
            Ok(())
        } else {
            Err(codes::CLOUD_DRIVE_REDIRECT_BLOCKED)
        }
    }
}

/// `<bucket>.oss-<region>.aliyuncs.com`：按标签比，不用字符串后缀（`evilaliyuncs.com` 不算）。
fn is_default_oss_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() != DEFAULT_OSS_LABEL_COUNT || labels.iter().any(|label| label.is_empty()) {
        return false;
    }
    let endpoint = labels[1];
    labels[2..] == DEFAULT_OSS_ROOT_LABELS
        && endpoint.starts_with(DEFAULT_OSS_ENDPOINT_PREFIX)
        && endpoint.len() > DEFAULT_OSS_ENDPOINT_PREFIX.len()
}
