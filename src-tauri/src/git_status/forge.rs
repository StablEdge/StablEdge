//! 远端地址解析与托管平台（GitHub / GitLab / Gitee …）识别。
//!
//! 纯函数，不触网：只按主机名判断平台，输出**已脱敏**的展示地址与网页地址。
//! 原始 URL（可能内嵌 `user:token@`）绝不外传（SEC6）。
//!
//! 支持的地址形态：
//! - 标准 URL：`https://host[:port]/owner/repo.git`、`ssh://git@host:2222/owner/repo.git`；
//! - scp 形式：`git@host:owner/repo.git`；
//! - 本地路径：`/srv/git/repo.git`、`C:\repos\repo.git`、`file:///...`。

use serde::Serialize;
use specta::Type;

use super::forge_constants as fc;

/// 托管平台。按主机名识别；识别不出的自建服务归入 [`GitProvider::Other`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitProvider {
    Github,
    Gitlab,
    Gitee,
    Gitcode,
    Bitbucket,
    AzureDevops,
    Gitea,
    Codeberg,
    /// 本机路径或 `file://` 远端。
    Local,
    /// 无法识别的自建服务。
    Other,
}

/// 解析后的远端地址（已脱敏）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRemoteUrl {
    pub provider: GitProvider,
    /// 主机名（小写，不含端口）；本地远端为 `None`。
    pub host: Option<String>,
    /// 仓库路径（如 `owner/repo`），去掉首尾 `/` 与 `.git` 后缀。
    pub repo_path: Option<String>,
    /// 去掉凭据后的展示地址。
    pub display_url: String,
    /// 推断出的仓库网页地址；无法推断时为 `None`。
    pub web_url: Option<String>,
}

/// 地址的语法分解（内部用）。
struct UrlParts {
    scheme: String,
    user: Option<String>,
    host: String,
    port: Option<u16>,
    path: String,
}

/// 解析远端地址并识别平台。
pub fn parse_remote_url(raw: &str) -> ParsedRemoteUrl {
    let raw = raw.trim();
    let Some(parts) = split_url(raw) else {
        return local_remote(raw);
    };
    let host = parts.host.to_ascii_lowercase();
    let provider = detect_provider(&host);
    let repo_path = normalize_repo_path(&parts.path);
    ParsedRemoteUrl {
        provider,
        display_url: display_url(&parts),
        web_url: web_url(provider, &parts, repo_path.as_deref()),
        host: Some(host),
        repo_path,
    }
}

/// 按主机名识别平台：先精确匹配公共服务，再按主机名关键字识别自建实例。
pub fn detect_provider(host: &str) -> GitProvider {
    let host = host.to_ascii_lowercase();
    for (suffix, provider) in fc::HOST_SUFFIXES {
        if host == *suffix || host.ends_with(&format!(".{suffix}")) {
            return *provider;
        }
    }
    let first_label = host.split('.').next().unwrap_or_default();
    for (keyword, provider) in fc::HOST_KEYWORDS {
        if first_label.contains(keyword) {
            return *provider;
        }
    }
    GitProvider::Other
}

fn local_remote(raw: &str) -> ParsedRemoteUrl {
    ParsedRemoteUrl {
        provider: GitProvider::Local,
        host: None,
        repo_path: None,
        display_url: raw.to_string(),
        web_url: None,
    }
}

fn split_url(raw: &str) -> Option<UrlParts> {
    if raw.contains(fc::SCHEME_SEPARATOR) {
        return split_scheme_url(raw);
    }
    split_scp_url(raw)
}

fn split_scheme_url(raw: &str) -> Option<UrlParts> {
    let parsed = url::Url::parse(raw).ok()?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme == fc::SCHEME_FILE {
        return None;
    }
    let host = parsed.host_str()?.trim_matches(['[', ']']).to_string();
    if host.is_empty() {
        return None;
    }
    let user = (!parsed.username().is_empty()).then(|| parsed.username().to_string());
    Some(UrlParts {
        scheme,
        user,
        host,
        port: parsed.port(),
        path: parsed.path().to_string(),
    })
}

/// scp 形式 `[user@]host:path`。冒号前不能有 `/`；单字母主机视为 Windows 盘符。
fn split_scp_url(raw: &str) -> Option<UrlParts> {
    let (head, path) = raw.split_once(':')?;
    if head.contains('/') || head.contains('\\') || path.starts_with('\\') {
        return None;
    }
    let (user, host) = match head.rsplit_once('@') {
        Some((user, host)) => (Some(user.to_string()), host),
        None => (None, head),
    };
    if host.len() <= fc::DRIVE_LETTER_MAX_LEN || host.is_empty() {
        return None;
    }
    Some(UrlParts {
        scheme: fc::SCHEME_SCP.to_string(),
        user,
        host: host.to_string(),
        port: None,
        path: path.to_string(),
    })
}

fn normalize_repo_path(path: &str) -> Option<String> {
    let trimmed = path.trim_matches('/');
    let trimmed = trimmed.strip_suffix(fc::GIT_SUFFIX).unwrap_or(trimmed);
    let trimmed = trimmed.trim_matches('/');
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// 展示地址：HTTP(S) 丢弃全部 userinfo（令牌常放在用户名位）；SSH 只保留用户名。
fn display_url(parts: &UrlParts) -> String {
    let keep_user = parts.scheme != fc::SCHEME_HTTP && parts.scheme != fc::SCHEME_HTTPS;
    let user = parts
        .user
        .as_deref()
        .filter(|_| keep_user)
        .map(|user| format!("{user}@"))
        .unwrap_or_default();
    if parts.scheme == fc::SCHEME_SCP {
        return format!("{user}{}:{}", parts.host, parts.path);
    }
    let port = parts.port.map(|p| format!(":{p}")).unwrap_or_default();
    format!(
        "{}://{user}{}{port}{}",
        parts.scheme, parts.host, parts.path
    )
}

fn web_url(provider: GitProvider, parts: &UrlParts, repo_path: Option<&str>) -> Option<String> {
    let repo_path = repo_path?;
    if provider == GitProvider::AzureDevops {
        return azure_web_url(repo_path);
    }
    let is_http = parts.scheme == fc::SCHEME_HTTP || parts.scheme == fc::SCHEME_HTTPS;
    if is_http {
        let port = parts.port.map(|p| format!(":{p}")).unwrap_or_default();
        return Some(format!(
            "{}://{}{port}/{repo_path}",
            parts.scheme, parts.host
        ));
    }
    // SSH 远端的网页端口与 SSH 端口无关；自建未知服务无法可靠推断网页地址。
    if provider == GitProvider::Other {
        return None;
    }
    Some(format!(
        "{}://{}/{repo_path}",
        fc::SCHEME_HTTPS,
        web_host(&parts.host)
    ))
}

/// SSH 专用主机名映射到网页主机名（如 `ssh.github.com` → `github.com`）。
fn web_host(host: &str) -> String {
    let lower = host.to_ascii_lowercase();
    lower
        .strip_prefix(fc::SSH_HOST_PREFIX)
        .filter(|rest| rest.contains('.'))
        .map(str::to_string)
        .unwrap_or(lower)
}

/// Azure DevOps：SSH `v3/org/project/repo`、HTTPS `org/project/_git/repo` 统一成网页地址。
fn azure_web_url(repo_path: &str) -> Option<String> {
    let segments: Vec<&str> = repo_path.split('/').collect();
    let (org, project, repo) = match segments.as_slice() {
        [fc::AZURE_SSH_VERSION, org, project, repo] => (*org, *project, *repo),
        [org, project, fc::AZURE_GIT_SEGMENT, repo] => (*org, *project, *repo),
        _ => return None,
    };
    Some(format!(
        "{}://{}/{org}/{project}/{}/{repo}",
        fc::SCHEME_HTTPS,
        fc::AZURE_WEB_HOST,
        fc::AZURE_GIT_SEGMENT
    ))
}

#[cfg(test)]
#[path = "forge_tests.rs"]
mod tests;
