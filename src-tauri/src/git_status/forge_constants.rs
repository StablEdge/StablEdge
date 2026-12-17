//! 远端地址解析与平台识别的字面量（单一来源，零魔法值）。

use super::forge::GitProvider;

/// 公共托管服务的主机名（精确匹配或作为后缀，如 `ssh.github.com`）。
pub const HOST_SUFFIXES: &[(&str, GitProvider)] = &[
    ("github.com", GitProvider::Github),
    ("gitlab.com", GitProvider::Gitlab),
    ("gitee.com", GitProvider::Gitee),
    ("gitcode.com", GitProvider::Gitcode),
    ("gitcode.net", GitProvider::Gitcode),
    ("bitbucket.org", GitProvider::Bitbucket),
    ("dev.azure.com", GitProvider::AzureDevops),
    ("visualstudio.com", GitProvider::AzureDevops),
    ("codeberg.org", GitProvider::Codeberg),
];

/// 自建实例按主机名首段关键字识别（如 `gitlab.example.com`、`gitea.corp.local`）。
/// 顺序即优先级。
pub const HOST_KEYWORDS: &[(&str, GitProvider)] = &[
    ("gitlab", GitProvider::Gitlab),
    ("gitea", GitProvider::Gitea),
    ("forgejo", GitProvider::Gitea),
    ("bitbucket", GitProvider::Bitbucket),
    ("github", GitProvider::Github),
];

pub const SCHEME_SEPARATOR: &str = "://";
pub const SCHEME_HTTP: &str = "http";
pub const SCHEME_HTTPS: &str = "https";
pub const SCHEME_FILE: &str = "file";
/// scp 形式地址（`git@host:path`）的内部 scheme 标记，不对外输出。
pub const SCHEME_SCP: &str = "scp";

/// Windows 盘符（`C:`）长度：scp 主机名不会这么短。
pub const DRIVE_LETTER_MAX_LEN: usize = 1;

pub const GIT_SUFFIX: &str = ".git";

/// SSH 专用主机名前缀（`ssh.github.com`、`ssh.dev.azure.com`）。
pub const SSH_HOST_PREFIX: &str = "ssh.";

/// Azure DevOps 地址片段。
pub const AZURE_WEB_HOST: &str = "dev.azure.com";
pub const AZURE_SSH_VERSION: &str = "v3";
pub const AZURE_GIT_SEGMENT: &str = "_git";
