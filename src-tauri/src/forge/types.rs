//! `forge` 命令的对外 DTO（经 specta + codegen 生成前端类型）。
//!
//! 任何 DTO 都不含令牌；账号只给掩码（[`ForgeAccountInfo::token_mask`]）。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;

/// `forge` 域错误：与 `git_status` 同形（code / message / retryable），
/// 命令层经 `commands::git::to_serializable` 映射。
pub type ForgeError = GitStatusError;
pub type ForgeResult<T> = Result<T, ForgeError>;

/// 首批开放 API 的托管平台。GitHub Enterprise Server、自建 GitLab 按主机区分。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgePlatform {
    Github,
    Gitlab,
    Gitee,
}

impl ForgePlatform {
    /// 账号键与 Keyring 条目名里使用的稳定标识。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::Gitee => "gitee",
        }
    }
}

/// 账号令牌的来源（旧索引没有此字段，按手填令牌处理）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeAccountOrigin {
    /// 用户粘贴的个人令牌。
    #[default]
    Manual,
    /// 用户点击「从 GitHub CLI 导入」：读取 gh 的令牌后另存的副本，之后不再依赖 gh。
    GhImport,
    /// GitHub 设备码登录（OAuth App）。
    DeviceFlow,
    /// 用户点击「从 GitLab CLI 导入」：读取 glab 的个人令牌后另存的副本，之后不再依赖 glab。
    GlabImport,
    /// 跟随 GitHub CLI 的登录（高级选项）：Keyring 里存的只是上次从 gh 读到的令牌，
    /// 使用前向 gh 核对，规则见 `forge::gh_reference`。
    GhReference,
}

/// 跟随 GitHub CLI 登录的账号核对不了 gh 的登录状态时的原因（Q-165）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeCliCheckIssue {
    /// 没找到 gh。
    NotInstalled,
    /// gh 没在限定时间内答复。
    Timeout,
    /// gh 跑不起来或读取失败（含版本过旧）。
    Failed,
}

/// 已连接账号（非敏感元数据 + 令牌掩码）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeAccountInfo {
    /// 账号键：`<platform>/<host>/<login>`，`forge_account_remove` / `forge_repo_create` 用它选账号。
    pub key: String,
    pub platform: ForgePlatform,
    /// 主机（可带端口），不含协议。
    pub host: String,
    /// 平台账号名。
    pub login: String,
    /// 令牌权限范围；`None` 表示平台不提供（GitHub fine-grained token、Gitee）。
    pub scopes: Option<Vec<String>>,
    /// 已知权限范围时，缺少的关键权限（只提示，不阻断）。
    pub missing_scopes: Vec<String>,
    /// 用户确认过、经明文 `http://` 访问该主机（设置页需长期显示风险标记）。
    pub allow_insecure_http: bool,
    /// 令牌掩码，如 `ghp_****`。
    pub token_mask: String,
    /// 添加时间（RFC 3339）。
    pub added_at: String,
    /// 令牌来源。
    #[serde(default)]
    pub origin: ForgeAccountOrigin,
    /// 登录已失效、宿主自己续不上（设备码令牌刷新失败；跟随的 GitHub CLI 登录变了或没了）：
    /// 令牌已删除，需要重新连接。
    #[serde(default)]
    pub reauth_required: bool,
    /// 跟随 GitHub CLI 登录的账号：连续多次或很久核对不了 gh 的登录状态时给出原因（令牌仍沿用上次读到的）。
    /// 读账号列表时由宿主现算（`forge::gh_reference_health`），不写进索引；其余情况为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_check_issue: Option<ForgeCliCheckIssue>,
}

/// 命名空间类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeNamespaceKind {
    /// 个人命名空间。
    User,
    /// GitHub / Gitee 组织。
    Organization,
    /// GitLab 群组（可嵌套，`path` 含 `/`）。
    Group,
}

/// 可创建仓库的命名空间。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeNamespace {
    pub kind: ForgeNamespaceKind,
    /// 传给 `forge_repo_create` 的 `namespace`。
    pub path: String,
    pub display_name: String,
}

/// 新仓库可见性（默认私有）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeVisibility {
    #[default]
    Private,
    Public,
}

/// 远端地址协议（默认 HTTPS）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeCloneProtocol {
    #[default]
    Https,
    Ssh,
}

/// 远端仓库地址（创建或已存在）。本身不执行任何 git 操作。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeRepoInfo {
    /// `owner/repo`（GitLab 可为多级群组路径）。
    pub full_path: String,
    pub web_url: String,
    pub https_url: String,
    pub ssh_url: String,
    pub protocol: ForgeCloneProtocol,
    /// 所选协议对应的地址，用于 `git remote add`。
    pub remote_url: String,
    /// 平台默认分支；空仓库可能没有。
    pub default_branch: Option<String>,
    /// `true` 为本次新建；`false` 为「使用已有仓库」。
    pub created: bool,
}

/// 合并请求（GitHub / Gitee PR、GitLab MR）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeMergeRequest {
    /// PR 编号 / MR iid。
    pub number: u64,
    pub url: String,
    pub title: String,
    pub source_branch: String,
    pub target_branch: String,
    pub draft: bool,
}

/// 提交的 CI 汇总状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeCiState {
    /// 排队或运行中。
    Pending,
    /// 全部成功。
    Success,
    /// 有失败。
    Failure,
    /// 没有触发 CI，或平台不支持。
    None,
}

/// 提交的 CI 汇总。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeCiStatus {
    pub state: ForgeCiState,
    /// 点击打开的运行页面（失败时优先指向失败的那一次）。
    pub web_url: Option<String>,
    /// 失败的运行名称。
    pub failed_runs: Vec<String>,
    /// 平台是否支持 CI 查询（Gitee 为 `false`）。
    pub supported: bool,
}

impl ForgeCiStatus {
    pub fn unsupported() -> Self {
        Self {
            state: ForgeCiState::None,
            web_url: None,
            failed_runs: Vec::new(),
            supported: false,
        }
    }
}

/// 创建合并请求的入参（域内使用）。
#[derive(Debug, Clone)]
pub struct MergeRequestDraft {
    pub source: String,
    pub target: String,
    pub title: String,
    pub body: String,
    pub draft: bool,
}

/// 创建仓库的入参（域内使用）。
#[derive(Debug, Clone)]
pub struct RepoCreateSpec {
    /// `None` 表示个人命名空间。
    pub namespace: Option<String>,
    pub name: String,
    pub visibility: ForgeVisibility,
    pub protocol: ForgeCloneProtocol,
}
