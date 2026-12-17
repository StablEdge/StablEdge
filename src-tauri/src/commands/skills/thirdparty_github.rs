//! 第三方 Skill（skills.sh 搜索结果）的 GitHub 仓库下载（Q334）。
//!
//! 凭据只用「设置 › 连接与账号 › 代码托管账号」里用户连接或导入的 github.com 账号，经共用取凭据
//! 入口 [`for_github_forge_only`]（与回写 / CI/CD 同一选账号口径：github.com 上按登记顺序第一个）。
//! **不读** `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，**不调用** `gh` 命令。
//!
//! - 有账号：带 `Authorization: Bearer` 走 API zipball（私有仓库也能拉，配额按账号算）；
//!   令牌被拒（401）返回 `FORGE_TOKEN_INVALID`。
//! - 没有账号：匿名先走归档直链（不占 API 匿名配额），再回退匿名 API zipball；两者都失败且
//!   属于 401 / 403 / 404 / 429（私有、不存在或被限流）时返回 `FORGE_ACCOUNT_REQUIRED`，
//!   提示去代码托管账号连接或导入。
//!
//! 令牌只在宿主内存里，不进日志与错误消息。
//!
//! Q-81：zipball 不再整包读进内存，经共享的 `response_to_file` 流式写到调用方给的临时文件，
//! 压缩包上限在下载过程中强制；超限立即中止、删掉半截文件并返回
//! `SKILL_INSTALL_ARCHIVE_TOO_LARGE`（不再回退另一条下载路径）。

use crate::commands::error::SerializableError;
use crate::commands::skills::install::map_install_error;
use crate::commands::skills::remote_archive::download_error;
use crate::commands::skills::types::thirdparty_err;
use crate::commands::skills::zip_atomic::ZipInstallError;
use crate::forge::codes as forge_codes;
use crate::forge::store::AccountStore;
use crate::issues::forge_credential::for_github_forge_only;
use crate::security::skill_install::{response_to_file, SkillInstallError};
use reqwest::StatusCode;
use std::path::Path;

const USER_AGENT: &str = "stabledge-desktop";
const ACCEPT_GITHUB: &str = "application/vnd.github+json";
const STEP_CREDENTIAL: &str = "skill_thirdparty_install.credential";
const STEP_DOWNLOAD: &str = "skill_thirdparty_install.download";
/// 匿名拉取被拒时的提示（前端按错误码另给本地化文案与跳转）。
const ANON_FAILED_HINT: &str =
    "匿名拉取 GitHub 仓库失败（仓库不存在、是私有仓库或匿名访问被限流）：\
请到「设置 › 连接与账号 › 代码托管账号」连接或导入 github.com 账号后重试";
const TOKEN_INVALID_HINT: &str = "代码托管账号的 GitHub 令牌无效或已失效：\
请到「设置 › 连接与账号 › 代码托管账号」重新连接";
/// 匿名拉取时视为「需要账号」的状态码：未授权、禁止（含限流）、不存在（私有仓库匿名访问即 404）、限流。
const ACCESS_DENIED_STATUSES: [StatusCode; 4] = [
    StatusCode::UNAUTHORIZED,
    StatusCode::FORBIDDEN,
    StatusCode::NOT_FOUND,
    StatusCode::TOO_MANY_REQUESTS,
];

/// GitHub 网页与 API 基址（测试注入本机 mock 服务）。
pub(super) struct GithubEndpoints<'a> {
    pub web: &'a str,
    pub api: &'a str,
}

pub(super) const GITHUB_PUBLIC: GithubEndpoints<'static> = GithubEndpoints {
    web: "https://github.com",
    api: "https://api.github.com",
};

enum FetchError {
    Status(StatusCode),
    /// 声明长度或已写字节超过压缩包上限：包本身不合规，换路径也没用。
    TooLarge,
    Other(String),
}

impl FetchError {
    fn access_denied(&self) -> bool {
        matches!(self, Self::Status(s) if ACCESS_DENIED_STATUSES.contains(s))
    }
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Status(status) => write!(f, "GitHub 返回 HTTP {status}"),
            Self::TooLarge => f.write_str("下载内容超过压缩包上限"),
            Self::Other(message) => f.write_str(message),
        }
    }
}

/// 代码托管里 github.com 账号的令牌；没有账号（或令牌缺失）时 `None`，按匿名拉取。
pub(super) fn account_token(store: &AccountStore) -> Result<Option<String>, SerializableError> {
    for_github_forge_only(store)
        .map(|cred| cred.map(|cred| cred.token))
        .map_err(|e| thirdparty_err(STEP_CREDENTIAL, e.message))
}

/// 取账号令牌并把 `owner/repo` 默认分支的 zipball 流式下载到 `destination`。
pub(super) async fn download_with_account(
    store: &AccountStore,
    client: &reqwest::Client,
    endpoints: &GithubEndpoints<'_>,
    owner: &str,
    repo: &str,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<(), SerializableError> {
    // `account_token` 读的是存着的令牌原文：设备码令牌快过期时先刷新，否则私有仓库会被当成令牌失效。
    crate::forge::oauth::refresh::refresh_due(store).await;
    let token = account_token(store)?;
    let target = Target {
        destination,
        max_archive_bytes,
    };
    download_zipball(client, endpoints, owner, repo, token.as_deref(), &target).await
}

/// 下载落盘位置与压缩包字节上限（两条回退路径共用）。
struct Target<'a> {
    destination: &'a Path,
    max_archive_bytes: u64,
}

/// 下载 zipball：有令牌走带认证的 API，没有令牌匿名（归档直链 → API）。
async fn download_zipball(
    client: &reqwest::Client,
    endpoints: &GithubEndpoints<'_>,
    owner: &str,
    repo: &str,
    token: Option<&str>,
    target: &Target<'_>,
) -> Result<(), SerializableError> {
    let api_url = format!("{}/repos/{owner}/{repo}/zipball", endpoints.api);
    if let Some(token) = token {
        return fetch(client, &api_url, Some(token), target)
            .await
            .map_err(|e| match e {
                FetchError::Status(status) if status == StatusCode::UNAUTHORIZED => {
                    SerializableError::new(forge_codes::TOKEN_INVALID, TOKEN_INVALID_HINT)
                }
                FetchError::TooLarge => too_large(),
                other => thirdparty_err(STEP_DOWNLOAD, other),
            });
    }

    let archive_url = format!("{}/{owner}/{repo}/archive/HEAD.zip", endpoints.web);
    let archive_err = match fetch(client, &archive_url, None, target).await {
        Ok(()) => return Ok(()),
        Err(FetchError::TooLarge) => return Err(too_large()),
        Err(e) => {
            tracing::warn!(owner, repo, error = %e, "归档直链匿名下载失败，回退匿名 API zipball");
            e
        }
    };
    let api_err = match fetch(client, &api_url, None, target).await {
        Ok(()) => return Ok(()),
        Err(FetchError::TooLarge) => return Err(too_large()),
        Err(e) => e,
    };
    let detail = format!("{api_err}（归档直链：{archive_err}）");
    if api_err.access_denied() || archive_err.access_denied() {
        return Err(SerializableError::new(
            forge_codes::ACCOUNT_REQUIRED,
            format!("{ANON_FAILED_HINT}（{detail}）"),
        ));
    }
    Err(thirdparty_err(STEP_DOWNLOAD, detail))
}

fn too_large() -> SerializableError {
    map_install_error(SkillInstallError::ArchiveTooLarge)
}

async fn fetch(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    target: &Target<'_>,
) -> Result<(), FetchError> {
    let mut req = client
        .get(url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, ACCEPT_GITHUB);
    if let Some(t) = token {
        req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| FetchError::Other(format!("请求 GitHub 失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(FetchError::Status(resp.status()));
    }
    // 失败时 `response_to_file` 已删掉半截文件，回退路径从头重写。
    let written = response_to_file(resp, target.destination, target.max_archive_bytes).await;
    match written.map_err(download_error) {
        Ok(_) => Ok(()),
        Err(ZipInstallError::Package(_)) => Err(FetchError::TooLarge),
        Err(ZipInstallError::Operation(message)) => Err(FetchError::Other(message)),
    }
}

#[cfg(test)]
#[path = "thirdparty_github_tests.rs"]
mod tests;
