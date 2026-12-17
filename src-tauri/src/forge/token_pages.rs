//! 各代码托管平台的个人令牌创建页（照抄前端 `forgeTokenLinks.ts`）：不给主机时的公网默认主机、
//! 页面路径、预填的查询串。平台差异只在本域（`forge`）里登记，调用方（终端桥 `forge.token.url`）
//! 只拿平台和主机来查，不写平台分支。

use super::constants::{GITEE_PUBLIC_HOST, GITHUB_PUBLIC_HOST};
use super::types::ForgePlatform;

const HTTPS_BASE: &str = "https://";
const HTTP_BASE: &str = "http://";
const GITLAB_PUBLIC_HOST: &str = "gitlab.com";

struct TokenPage {
    platform: ForgePlatform,
    default_host: &'static str,
    path: &'static str,
    query: &'static str,
}

const TOKEN_PAGES: [TokenPage; 3] = [
    TokenPage {
        platform: ForgePlatform::Github,
        default_host: GITHUB_PUBLIC_HOST,
        path: "/settings/tokens/new",
        query: "scopes=repo,read:org&description=StablEdge",
    },
    TokenPage {
        platform: ForgePlatform::Gitlab,
        default_host: GITLAB_PUBLIC_HOST,
        path: "/-/user_settings/personal_access_tokens",
        query: "name=StablEdge&scopes=api",
    },
    TokenPage {
        platform: ForgePlatform::Gitee,
        default_host: GITEE_PUBLIC_HOST,
        path: "/profile/personal_access_tokens",
        query: "",
    },
];

fn page_of(platform: ForgePlatform) -> &'static TokenPage {
    TOKEN_PAGES
        .iter()
        .find(|page| page.platform == platform)
        .unwrap_or(&TOKEN_PAGES[0])
}

/// 平台标识（与 `ForgePlatform::as_str` 同一套）；只认有令牌创建页的平台。
pub fn parse_platform(raw: &str) -> Option<ForgePlatform> {
    TOKEN_PAGES
        .iter()
        .map(|page| page.platform)
        .find(|platform| platform.as_str() == raw)
}

/// 不给主机时用的公网默认主机。
pub fn default_host(platform: ForgePlatform) -> &'static str {
    page_of(platform).default_host
}

/// 令牌创建页地址（纯函数）：`host` 已规范化；`insecure` 是用户确认过明文访问且输入带 `http://`。
pub fn page_url(platform: ForgePlatform, host: &str, insecure: bool) -> String {
    let page = page_of(platform);
    let base = if insecure { HTTP_BASE } else { HTTPS_BASE };
    if page.query.is_empty() {
        format!("{base}{host}{}", page.path)
    } else {
        format!("{base}{host}{}?{}", page.path, page.query)
    }
}

/// 用户输入的主机是否明确写了 `http://`（大小写不敏感）。
pub fn is_plain_http(raw: &str) -> bool {
    raw.to_ascii_lowercase().starts_with(HTTP_BASE)
}

#[cfg(test)]
#[path = "token_pages_tests.rs"]
mod tests;
