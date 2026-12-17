//! `cicd` 命令与事件的对外 DTO（经 specta + codegen 生成前端类型）。任何 DTO 都不含令牌。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::forge::types::ForgePlatform;

/// 统一运行状态（各平台映射见 `normalize.rs`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdRunState {
    Queued,
    Running,
    /// 等待人工确认 / 手动任务（GitLab `manual`、GitHub `waiting` / `action_required`）。
    Manual,
    Success,
    Failed,
    Canceled,
    Skipped,
}

impl CicdRunState {
    /// 不会再变化的状态；`Manual` 视为未结束（用户可能随后放行）。
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Success | Self::Failed | Self::Canceled | Self::Skipped
        )
    }

    /// 徽标汇总的严重度：失败 > 运行中 / 排队 > 待确认 > 成功 > 取消 > 跳过。
    pub fn severity(self) -> u8 {
        match self {
            Self::Failed => 6,
            Self::Running => 5,
            Self::Queued => 4,
            Self::Manual => 3,
            Self::Success => 2,
            Self::Canceled => 1,
            Self::Skipped => 0,
        }
    }
}

/// 一次运行（GitHub workflow run / GitLab pipeline）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdRun {
    /// 平台运行 ID（字符串化，避免 JS 精度问题）。
    pub id: String,
    /// 展示用编号（GitHub run_number / GitLab iid）。
    pub number: Option<u64>,
    /// workflow 名称；GitLab 为 pipeline 名或固定文案。
    pub name: String,
    /// 仓库内 CI 配置路径（`/` 分隔），用于与本地文件对齐。
    pub config_path: Option<String>,
    pub branch: Option<String>,
    pub commit: String,
    /// 触发事件（push / workflow_dispatch / web / api ...）。
    pub event: Option<String>,
    pub state: CicdRunState,
    pub web_url: Option<String>,
    /// RFC 3339。
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    /// 重跑次数（GitHub run_attempt）。
    pub attempt: Option<u32>,
}

/// 某个提交的全部运行与汇总状态（状态栏徽标用；汇总规则见 `normalize::worst`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdCommitStatus {
    pub commit: String,
    pub runs: Vec<CicdRun>,
    /// 没有运行时为 `None`。
    pub overall: Option<CicdRunState>,
}

/// 任务内的步骤（只有 GitHub 提供）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdStep {
    pub number: u32,
    pub name: String,
    pub state: CicdRunState,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
}

/// 运行里的任务（GitHub job / GitLab job）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdJob {
    pub id: String,
    pub name: String,
    /// GitLab stage；GitHub 为空。
    pub stage: Option<String>,
    pub state: CicdRunState,
    pub web_url: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    /// 运行机器标签（GitHub labels / GitLab tag_list）。
    pub runner_labels: Vec<String>,
    pub steps: Vec<CicdStep>,
    /// GitLab 手动任务，可以「运行」。
    pub playable: bool,
}

/// 运行产物。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdArtifact {
    pub id: String,
    pub name: String,
    pub size_bytes: Option<u64>,
    pub expired: bool,
    /// GitLab 产物属于某个任务；GitHub 为空。
    pub job_id: Option<String>,
}

/// 运行详情。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdRunDetail {
    pub run: CicdRun,
    pub jobs: Vec<CicdJob>,
    pub artifacts: Vec<CicdArtifact>,
}

/// 日志里指向仓库内文件的位置（已确认本地存在，可在编辑区打开）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdFileRef {
    /// 仓库相对路径（`/` 分隔）。
    pub path: String,
    pub line: u32,
    pub column: Option<u32>,
}

/// 失败任务的日志片段（已脱敏、限长）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdLogExcerpt {
    pub job_id: String,
    pub job_name: String,
    /// 定位到的失败步骤名。
    pub step: Option<String>,
    pub text: String,
    /// 是否截掉了前面的内容。
    pub truncated: bool,
    pub file_refs: Vec<CicdFileRef>,
}

/// 手动运行参数类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdInputKind {
    String,
    Boolean,
    Choice,
    Number,
    Environment,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdInput {
    pub name: String,
    pub description: Option<String>,
    pub kind: CicdInputKind,
    pub required: bool,
    pub default: Option<String>,
    pub options: Vec<String>,
}

/// 本地 CI 配置检查的严重度。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdLintLevel {
    Error,
    Warning,
}

/// 本地 CI 配置检查结果（`kind` 供前端选文案）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdLintIssue {
    pub path: String,
    pub line: Option<u32>,
    pub level: CicdLintLevel,
    /// `yaml_syntax` | `no_jobs` | `secrets_any_branch` | `pull_request_target`。
    pub kind: String,
    /// 原始说明（YAML 解析错误等），可能为空。
    pub detail: Option<String>,
}

/// 仓库里的一个 CI 配置（GitHub workflow 文件 / GitLab `.gitlab-ci.yml`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdWorkflow {
    /// 触发用的标识：GitHub 为文件名（如 `build.yml`）；GitLab 为配置路径。
    pub id: String,
    pub name: String,
    /// 仓库相对路径（本地文件）。
    pub path: String,
    /// 可以手动运行（GitHub `workflow_dispatch`；GitLab 总是可以新建 pipeline）。
    pub dispatchable: bool,
    pub inputs: Vec<CicdInput>,
    /// GitLab：参数来自 `spec:inputs`（触发时按 inputs 传，否则按变量传）。
    pub spec_inputs: bool,
    /// 用到付费 / 高倍率机器（macOS 等）。
    pub costly: bool,
    pub pinned: bool,
    pub alias: Option<String>,
    /// 本地文件与远端分支上的版本不同（有未推送 / 未提交的修改）。
    pub locally_modified: bool,
    pub lint: Vec<CicdLintIssue>,
}

/// 项目接入状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdProjectStatus {
    /// 不是 git 仓库或没有可识别的远端。
    NoRemote,
    /// 远端平台不提供 CI 接口。
    Unsupported,
    /// 远端主机还没有账号。
    AccountRequired,
    /// 同主机有多个账号，需要用户选一次。
    AccountChoice,
    Ready,
}

/// 当前项目与平台的对齐结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdProject {
    pub status: CicdProjectStatus,
    /// 仓库根目录（绝对路径），后续命令都用它。
    pub repo_root: String,
    pub remote: Option<String>,
    /// 可选的远端名（多远端时在项目设置里切换）。
    pub remotes: Vec<String>,
    pub platform: Option<ForgePlatform>,
    pub host: Option<String>,
    pub repo_path: Option<String>,
    pub account_key: Option<String>,
    /// 同主机的候选账号键。
    pub candidates: Vec<String>,
    /// 令牌可以运行 / 取消 / 重跑（已知只读时为 `false`）。
    pub can_write: bool,
    /// 本地仓库里是否有 CI 配置。
    pub has_config: bool,
}

/// 运行前检查项。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdPrecheckKind {
    BranchUnpublished,
    UnpushedCommits,
    DirtyWorktree,
    AlreadyRunning,
    CostlyRunner,
    ReadOnly,
    ConfigModified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdPrecheckLevel {
    /// 不能继续。
    Block,
    /// 需要用户确认才能继续。
    Warn,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdPrecheck {
    pub kind: CicdPrecheckKind,
    pub level: CicdPrecheckLevel,
    /// 未推送提交数 / 未提交文件数。
    pub count: Option<u32>,
    /// `AlreadyRunning` 时为正在运行的那次。
    pub run_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdPreflight {
    pub branch: Option<String>,
    pub checks: Vec<CicdPrecheck>,
}

/// 跟踪来源：决定通知与是否唤醒对话。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdTrackOrigin {
    Push,
    Manual,
    Agent,
}

/// `cicd_run_updated` 事件载荷（`docs/events.md` §2.23）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdRunUpdate {
    pub repo_root: String,
    pub origin: CicdTrackOrigin,
    /// Agent 触发时所属对话。
    pub thread_id: Option<String>,
    /// `None`：等待窗口内平台没有创建运行（推送未触发 CI）。
    pub run: Option<CicdRun>,
    pub commit: String,
    pub previous: Option<CicdRunState>,
}

/// `cicd_download_progress` 事件载荷（`docs/events.md` §2.24）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdDownloadProgress {
    pub artifact_id: String,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    /// 完成后的本地路径。
    pub path: Option<String>,
    pub done: bool,
}

/// 项目设置（按仓库根目录记忆）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdBinding {
    pub remote: Option<String>,
    pub account_key: Option<String>,
    #[serde(default)]
    pub pinned: Vec<String>,
    #[serde(default)]
    pub aliases: BTreeMap<String, String>,
    /// 绑定时的远端地址：项目目录移动后按它重新匹配。
    #[serde(default)]
    pub remote_url: Option<String>,
}
