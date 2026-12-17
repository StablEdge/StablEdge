//! GitHub 凭据来源的界面视图：设置页、校验结果、平台状态里显示「有没有可用凭据、以谁的身份」。
//!
//! 只有来源种类、login 与「代码托管账号令牌缺失」三项，**绝不带令牌或任何片段**。
//! 视图按读路径实时算（[`super::forge_credential::resolve`]），不写库。

use super::forge_credential::{resolve, CredFailure, GithubCred, GithubCredEnv};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 凭据来源种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GithubCredentialKind {
    /// 代码托管账号（github.com）。
    Forge,
    /// 没有 github.com 的代码托管账号，或账号的令牌缺失。
    None,
    /// 存储读不了（账号索引坏了、钥匙串打不开、任务库读失败），说不准。
    Unknown,
}

/// 一份凭据的来源与身份（不含令牌）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GithubCredentialView {
    pub kind: GithubCredentialKind,
    /// 代码托管账号的 login；没有可用凭据或不知道时为 `None`。
    pub login: Option<String>,
    /// 代码托管里有 github.com 账号但令牌缺失（因此拿不到凭据，要重新连接）。
    pub forge_token_missing: bool,
}

impl GithubCredentialView {
    pub fn from_cred(cred: &GithubCred) -> Self {
        Self {
            kind: GithubCredentialKind::Forge,
            login: Some(cred.login.trim().to_owned()).filter(|login| !login.is_empty()),
            forge_token_missing: false,
        }
    }

    pub(crate) fn from_failure(failure: &CredFailure) -> Self {
        Self {
            kind: if failure.unreadable {
                GithubCredentialKind::Unknown
            } else {
                GithubCredentialKind::None
            },
            login: None,
            forge_token_missing: failure.forge_token_missing,
        }
    }

    pub(crate) fn from_result(result: &Result<GithubCred, CredFailure>) -> Self {
        match result {
            Ok(cred) => Self::from_cred(cred),
            Err(failure) => Self::from_failure(failure),
        }
    }
}

/// 凭据视图（与后台同步、接单、回写同一口径）。
pub fn view_for(conn: &Connection, env: &GithubCredEnv<'_>) -> GithubCredentialView {
    GithubCredentialView::from_result(&resolve(conn, env))
}
