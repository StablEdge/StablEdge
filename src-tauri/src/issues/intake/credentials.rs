//! 来源凭据。全部在 OS Keyring，库里与设置里都不存，前端拿不到明文：
//!
//! - GitHub：用代码托管里 github.com 的账号（`issues::forge_credential`），不经这里。早期与 41-4 共用
//!   的任务同步令牌（条目 `issue-sync|<user_hash>|github`）从 0.4.5 起不读（Q-159）。
//! - 飞书项目：41-4 的条目，经 [`CredentialVault`] 只读，不另存。
//! - 飞书 IM：用远端控制里的飞书账号，凭据归渠道管，这里不碰。
//!
//! 校验结果只给「是否成功 + 缺哪些权限」，从不回显凭据。
//!
//! StablEdge Me 档没有任务同步（Q-604 乙），飞书项目来源只在团队版：[`IntakeSecrets`] 只剩用户散列。

#[cfg(not(feature = "me"))]
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_CREDENTIAL_MISSING};
#[cfg(not(feature = "me"))]
use crate::issues::sync::constants::PLATFORM_FEISHU_PROJECT;
#[cfg(not(feature = "me"))]
use crate::issues::sync::credentials::{
    CredentialVault, KeyringSyncSecrets, PlatformCredentials, SyncSecretStore,
};
use serde::{Deserialize, Serialize};
#[cfg(not(feature = "me"))]
use std::sync::Arc;

/// 连接校验结果：只有成功与否和缺的权限，不含凭据。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeConnectionCheck {
    pub ok: bool,
    pub missing_scopes: Vec<String>,
    /// 失败时给用户看的原因（不含凭据）。
    pub message: Option<String>,
    /// 校验通过时，凭据对应的本人身份（GitHub login / 飞书机器人名），用来认出自己发的评论。
    pub identity: Option<String>,
    /// 具名问题（错误码 + 涉及的对象），前端按码给出处理指引。只有走远端控制渠道的飞书校验会填。
    #[serde(default)]
    pub problems: Vec<IntakeCheckProblem>,
    /// GitHub 校验时每个仓库在 GitHub 上是否私有（Q308）：设置页据此提示公开仓库、私有仓库置灰「公开」。
    /// 只是提示，不会自动改设置；读不到的仓库不列。
    #[serde(default)]
    #[specta(optional)]
    pub repo_visibility: Vec<super::public_types::RepoVisibility>,
    /// GitHub 校验用的是哪份凭据（代码托管账号）；其它来源为 `None`。不含令牌。
    #[serde(default)]
    #[specta(optional)]
    pub github_credential: Option<crate::issues::forge_credential_view::GithubCredentialView>,
}

/// 连接校验里的一个具名问题。`code` 是 `issues::codes` 里的 `ISSUE_INTAKE_*`。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeCheckProblem {
    pub code: String,
    /// 涉及的群 id / 账号 id；整体性问题为空。
    pub target: Option<String>,
    /// 底层错误码（连接器或飞书的），便于对照排查。
    pub detail: Option<String>,
}

#[cfg(not(feature = "me"))]
fn missing(message: &str) -> IssueError {
    IssueError::new(ISSUE_INTAKE_CREDENTIAL_MISSING, message)
}

/// 凭据读写入口。生产用 41-4 的 Keyring 实现，测试注入 `MemorySyncSecrets`。
pub struct IntakeSecrets {
    // Me 档只存不读：形状两种形态一致，调用方（run_loop、测试夹具）不分形态。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub user_hash: String,
    #[cfg(not(feature = "me"))]
    pub secrets: Arc<dyn SyncSecretStore>,
}

impl IntakeSecrets {
    #[cfg(not(feature = "me"))]
    pub fn keyring(user_hash: String, service: &str) -> Self {
        Self {
            user_hash,
            secrets: Arc::new(KeyringSyncSecrets::new(service)),
        }
    }

    /// Me：没有 41-4 的保险箱，只记用户散列。
    #[cfg(feature = "me")]
    pub fn keyring(user_hash: String, _service: &str) -> Self {
        Self { user_hash }
    }
}

#[cfg(not(feature = "me"))]
impl IntakeSecrets {
    /// 41-4 的保险箱（只读用，取飞书项目的条目）。
    pub(crate) fn vault(&self) -> CredentialVault<'_> {
        CredentialVault {
            store: self.secrets.as_ref(),
            user_scope: &self.user_hash,
        }
    }

    /// 旧的 GitHub 任务同步令牌的条目名：宿主已不读它，只有测试要往里放一枚令牌，验证「存着也不用、不删」。
    #[cfg(test)]
    pub fn github_entry(&self) -> String {
        self.vault()
            .entry_name(crate::issues::sync::constants::PLATFORM_GITHUB)
    }

    /// 飞书项目同步凭据（41-4 的条目，只读）：回复未映射工作项时用。
    pub fn feishu_project_credentials(&self) -> IssueResult<PlatformCredentials> {
        self.vault()
            .load(PLATFORM_FEISHU_PROJECT)
            .map_err(|e| missing(&e.message))
    }
}
