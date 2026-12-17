//! 平台规格的数据形状（0.4.7 §4.1）。每个外部任务平台一行 [`PlatformSpec`]，业务代码按表查，
//! 不按平台名分支；厂商名只出现在表数据（[`super::table`]）、适配器（[`super::adapters`]）、
//! i18n 与图标资源里。
//!
//! P1 只立骨架：插件、远端为准等变体由 P2～P12 的适配器才会构造 / 读取，先放行未使用告警。
#![allow(dead_code)]

#[cfg(not(feature = "me"))]
use crate::issues::sync::{
    credentials::PlatformCredentials, error::SyncResult, http::SyncHttp, mirror::IssueMirror,
};
use crate::issues::tier::Tier;

#[path = "spec_binding.rs"]
mod binding;
pub use binding::{BindingSpec, TargetKind, TokenOptionSpec};

/// 平台大类：任务跟踪、审批、代码托管、即时通讯。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlatformCategory {
    Tracker,
    Approval,
    Forge,
    Im,
}

/// 外部对象的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObjectKind {
    Task,
    Approval,
    Issue,
    /// 变更请求（合并请求 / 拉取请求）。对象种类只表示「是什么」；「待我审查」是拉取的筛选条件，
    /// 写在该来源的 CLI 规格里，不单开种类。
    ChangeRequest,
}

/// 版本开关。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditionGate {
    /// 个人版、团队版都有。
    All,
    /// 只给团队版。
    TeamOnly,
}

impl EditionGate {
    /// 当前版本能不能用。
    pub const fn allows(self, team_edition: bool) -> bool {
        match self {
            EditionGate::All => true,
            EditionGate::TeamOnly => team_edition,
        }
    }

    /// 由「是否只给团队版」的布尔常量换算（沿用 `FEISHU_TEAM_ONLY` 这类开关）。
    pub const fn team_only_if(team_only: bool) -> Self {
        if team_only {
            EditionGate::TeamOnly
        } else {
            EditionGate::All
        }
    }

    pub const fn team_only(self) -> bool {
        matches!(self, EditionGate::TeamOnly)
    }
}

/// 凭据从哪里来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Credential {
    /// 宿主钥匙串（41-4 同步凭据）：`fields` 全部字段，`plain_fields` 设置页可明文显示的字段。
    Vault {
        fields: &'static [&'static str],
        plain_fields: &'static [&'static str],
    },
    /// 代码托管账号（`forge_credential`）：设置页不显示字段；`vault_fields` 是同步层仍按
    /// 钥匙串口径认的字段名（保存 / 删除时校验用）。
    /// 待确认：方案 §4.1 只列了 Vault / CliManaged / McpOAuth / Plugin 四种。
    ForgeAccount {
        vault_fields: &'static [&'static str],
    },
    /// 渠道账号（IM 渠道的机器人 / 本人 open_id，由准入设置维护）。待确认：同上。
    ChannelAccount,
    /// 本机 CLI 自己管登录态（推荐目录里的条目 id，P2 安装）。
    CliManaged { catalog_id: &'static str },
    /// MCP OAuth（P2b）。
    McpOAuth { catalog_id: &'static str },
    /// 插件自带凭据。
    Plugin { plugin_id: &'static str },
}

impl Credential {
    /// 宿主钥匙串里要认的字段；不走钥匙串的返回 `None`。
    pub const fn vault_fields(self) -> Option<&'static [&'static str]> {
        match self {
            Credential::Vault { fields, .. } => Some(fields),
            Credential::ForgeAccount { vault_fields } => Some(vault_fields),
            Credential::ChannelAccount
            | Credential::CliManaged { .. }
            | Credential::McpOAuth { .. }
            | Credential::Plugin { .. } => None,
        }
    }
}

/// 回写能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WritebackCaps {
    pub comment: bool,
    pub complete: bool,
    pub reopen: bool,
    pub transition: bool,
    /// 审批：同意 / 拒绝。
    pub decide: bool,
}

impl WritebackCaps {
    pub const NONE: Self = Self {
        comment: false,
        complete: false,
        reopen: false,
        transition: false,
        decide: false,
    };
}

/// 平台能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Caps {
    /// 本机任务能镜像到平台（41-4 同步）。
    pub mirror: bool,
    /// 宿主轮询拉取进待接入。
    pub pull_intake: bool,
    /// 渠道推送进待接入（IM）。
    pub channel_intake: bool,
    pub writeback: WritebackCaps,
}

/// 准入规则（41-3 的来源准入表）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IntakeRule {
    /// 是否必须 @ 或私聊。
    pub requires_directed: bool,
    /// 接入时的档位上限（再与策略上限取小）。
    pub default_tier: Tier,
    /// 发起人标识在界面上可直接显示（如 login），否则按来源兜底。
    pub actor_readable: bool,
    /// 白名单为空时默认放行（指派给我的外部单）。P5 设置接上后才生效。待确认。
    pub default_allow: bool,
}

/// 拉取游标。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cursor {
    /// 按更新时间增量拉。
    Time,
    /// 拉全量快照比对。
    Snapshot,
}

/// 写回冲突怎么处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Conflict {
    /// 本机为准覆盖。
    LocalWins,
    /// 先等下一次拉取吸收外部改动（标题 / 描述会回流的平台）。
    HoldUntilPull,
    /// 远端为准。
    RemoteWins,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncSpec {
    pub poll_interval_ms: i64,
    pub cursor: Cursor,
    pub conflict: Conflict,
}

/// 外部链接怎么打开。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkScheme {
    /// https 网页。
    Web,
    /// 宿主内部标识（如 `feishu:<chat>/<message>`），界面不当网页打开。
    Internal,
}

/// 原生镜像适配器的构造函数（任务同步只属于团队版，Me 档没有）。
#[cfg(not(feature = "me"))]
pub type MirrorFactory = fn(SyncHttp, &PlatformCredentials) -> SyncResult<Box<dyn IssueMirror>>;

#[derive(Clone, Copy)]
pub struct NativeMirror {
    /// 生产 API 基址。
    pub api_base: &'static str,
    #[cfg(not(feature = "me"))]
    pub build: MirrorFactory,
}

impl std::fmt::Debug for NativeMirror {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NativeMirror")
            .field("api_base", &self.api_base)
            .finish_non_exhaustive()
    }
}

/// 平台怎么接进来。
#[derive(Debug, Clone, Copy)]
pub enum Adapter {
    /// 宿主内置（Rust 适配器）；`mirror` 为空表示没有 41-4 镜像（如 IM 渠道）。
    Native { mirror: Option<NativeMirror> },
    /// 本机 CLI，按声明文件驱动（格式与执行器见 `cli_spec` / `cli_exec` / `cli_adapter`，0.4.7 P4）。
    Cli { spec_file: &'static str },
    /// MCP 工具，按声明文件驱动。TODO(P2b/P4): OAuth 与工具映射。
    Mcp { spec_file: &'static str },
    /// 插件 worker。TODO(P8): 插件宿主。
    Plugin {
        plugin_id: &'static str,
        worker: &'static str,
    },
}

impl Adapter {
    /// 有原生镜像时返回它。
    pub fn native_mirror(&self) -> Option<&NativeMirror> {
        match self {
            Adapter::Native { mirror: Some(m) } => Some(m),
            _ => None,
        }
    }
}

/// 界面怎么显示（前端经 codegen 拿到同一份，见 `src/generated/platformSpec.ts`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiSpec {
    /// 筛选条的来源分组（前端 `SOURCE_TAG_KEYS` 之一；不在其中的按「外部」兜底）。
    pub tag_group: &'static str,
    /// 标签色调。
    pub tone: &'static str,
    /// 图标资源键。
    pub icon_ref: &'static str,
    /// i18n 键前缀（`pages:issues.intake.source.<id>`）。
    pub i18n_prefix: &'static str,
}

/// 外部会话来源标注（P3 外部会话闸门用；这里只放数据）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Origin {
    pub origin_platform: &'static str,
    pub origin_kind: &'static str,
    /// 同一来源里按外链路径细分对象类型（如合并请求）；`None` 一律用 `origin_kind`。
    pub link_kind: Option<LinkKind>,
}

/// 外链路径含 `marker` 时对象类型改报 `kind`（UB 待办来源字段，P10）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkKind {
    pub marker: &'static str,
    pub kind: &'static str,
}

/// 一个外部任务平台。
#[derive(Debug, Clone, Copy)]
pub struct PlatformSpec {
    /// 稳定 id：`[a-z0-9_]`，不含 `:`（白名单写 `<id>:<发起人>`）。同时是库里 `source` 列、
    /// 41-4 平台标识、Keyring 条目名里的平台段。
    pub id: &'static str,
    pub category: PlatformCategory,
    pub object_kind: ObjectKind,
    pub credential: Credential,
    pub edition: EditionGate,
    pub binding: BindingSpec,
    pub caps: Caps,
    pub intake: IntakeRule,
    /// IM 渠道没有同步。待确认：方案 §4.1 里 `sync` 不是可选的。
    pub sync: Option<SyncSpec>,
    pub link: LinkScheme,
    pub adapter: Adapter,
    pub ui: UiSpec,
    pub origin: Origin,
}

impl PlatformSpec {
    /// 写回冲突是否先等拉取。
    pub fn holds_on_conflict(&self) -> bool {
        self.sync
            .is_some_and(|s| s.conflict == Conflict::HoldUntilPull)
    }
}
