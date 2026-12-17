//! 连接与账号中心的对外视图（经 specta + codegen 生成前端类型）。
//!
//! 全部是只读投影：任何字段都不含令牌、密钥或它们的片段。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::forge::types::ForgeCliCheckIssue;

/// 中心里列出的平台。IM 渠道的取值与 `channel::config::ConnectorProvider` 的序列化名一致
/// （`catalog` 的测试守着这一点），前端据此把远端控制里的账号归到对应的卡片下。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectPlatformId {
    Github,
    Gitlab,
    Gitee,
    FeishuProject,
    Linear,
    Lark,
    Dingtalk,
    Wecom,
    Slack,
    Discord,
    Telegram,
    Qq,
}

/// 平台分组（总览页的三段）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectCategory {
    /// 代码托管。
    Forge,
    /// 任务与项目。
    Tracker,
    /// IM 与远端控制。
    Im,
}

/// 一个身份能用来做什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectCapabilityKind {
    /// 建仓库、查找和创建合并请求。
    Repository,
    /// 查看 CI 状态、手动运行。
    Ci,
    /// 任务双向同步。
    IssueSync,
    /// 派任务进来（接单与回写）。
    IssueIntake,
    /// 收发消息、远端控制。
    Messaging,
}

/// 能力状态。每个能力单独算，不再只有一个「已连接」。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectCapabilityState {
    /// 可用。
    Available,
    /// 查不出权限（平台不提供权限范围），不当成一定可用。
    Unverified,
    /// 已知缺少关键权限（见身份的 `missing_scopes`）。
    MissingScope,
    /// 令牌已失效或被删除，需要重新登录。
    NeedsReauth,
    /// 这个平台或这台服务器上还没有适配器。
    Unsupported,
    /// 凭据没填全。
    NotConfigured,
}

/// 平台目录里一项能力的支持情况。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectCapabilitySupport {
    pub kind: ConnectCapabilityKind,
    /// 已有适配器；`false` 即界面上的「暂不支持」。
    pub supported: bool,
}

/// 某个身份的一项能力。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectCapability {
    pub kind: ConnectCapabilityKind,
    pub state: ConnectCapabilityState,
}

/// 身份种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectIdentityKind {
    /// 个人账号。
    Personal,
    /// 插件凭据（飞书项目）。
    Plugin,
}

/// 凭据是怎么来的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectIdentitySource {
    /// 用户粘贴的个人令牌。
    ManualToken,
    /// GitHub 设备码登录。
    DeviceFlow,
    /// 从 GitHub CLI 导入的副本。
    GhImport,
    /// 从 GitLab CLI 导入的副本。
    GlabImport,
    /// 跟随 GitHub CLI 的登录（不另存独立副本，使用前向 gh 核对）。
    GhReference,
    /// 任务同步里存的插件凭据。
    PluginCredential,
}

/// 一个已保存的身份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectIdentity {
    /// 稳定标识：`forge:<账号键>` 或 `sync:<平台>`（IM 渠道账号由前端拼成 `channel:<渠道>:<账号>`）。
    pub id: String,
    /// 服务器主机（可带端口，不含协议）；没有主机概念的身份为 `None`。
    pub host: Option<String>,
    /// 是平台的官方服务器（github.com、gitlab.com、gitee.com），不是自建的。
    pub official: bool,
    /// 用户确认过经明文 `http://` 访问。
    pub insecure_http: bool,
    /// 显示名（账号名）；不知道时为 `None`。
    pub display_name: Option<String>,
    pub kind: ConnectIdentityKind,
    pub source: ConnectIdentitySource,
    /// 添加或导入时间（RFC 3339）；旧数据没有时为 `None`。
    pub added_at: Option<String>,
    /// 代码托管账号的键，管理、断开时传给 `forge_*` 命令；其它身份为 `None`。
    pub forge_account_key: Option<String>,
    /// 已知的权限范围；`None` 表示平台不提供。
    pub scopes: Option<Vec<String>>,
    /// 已知权限范围时缺少的关键权限。
    pub missing_scopes: Vec<String>,
    pub capabilities: Vec<ConnectCapability>,
    /// 跟随 GitHub CLI 登录的账号核对不了 gh 的登录状态时的原因（令牌仍沿用上次读到的）；其余为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_check_issue: Option<ForgeCliCheckIssue>,
}

/// 绑定的用途。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectBindingUsage {
    IssueSync,
    IssueIntake,
}

/// 一个用途现在指向哪、用的是谁。平台支持某个用途时总会给出一条，没配置时 `targets` 为空。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectBinding {
    pub usage: ConnectBindingUsage,
    /// 仓库、空间或群；没配置时为空。
    pub targets: Vec<String>,
    pub enabled: bool,
    /// 现在实际会用的身份（[`ConnectIdentity::id`]，IM 渠道为 `channel:<渠道>:<账号>`）；没有可用身份时为 `None`。
    pub identity_id: Option<String>,
    /// 有多个候选身份、用户又没指定：现在用的是登记顺序第一个，重新登录后可能换人，界面应提示选定。
    pub identity_ambiguous: bool,
}

/// 一张平台卡。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectPlatformView {
    pub platform: ConnectPlatformId,
    pub category: ConnectCategory,
    /// 支持连接自建服务器。
    pub self_hosted: bool,
    /// 当前版本提供这个平台（飞书项目只在团队版）。
    pub available: bool,
    /// 平台目录：各项能力有没有适配器。全部为 `false` 的平台整张卡标「暂不支持」。
    pub capabilities: Vec<ConnectCapabilitySupport>,
    /// 已保存的身份。IM 渠道的账号在远端控制里管，这里恒为空，由前端从远端控制的状态补上。
    pub identities: Vec<ConnectIdentity>,
    pub bindings: Vec<ConnectBinding>,
    /// 这个平台的账号或设置有一处没读出来（账号索引损坏、钥匙串打不开、任务库读失败）：
    /// 上面的内容可能不全，界面显示「读取失败」，不要当成「没有连接」。
    pub read_failed: bool,
}

/// `connect_hub_overview` 的返回值：全部平台，按总览页的展示顺序。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectHubOverview {
    pub platforms: Vec<ConnectPlatformView>,
}
