use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashSet;
mod peer_origin; // 名单条目来源（扫码自动 / 手工），微信换号时据此收回自动条目。
mod provider_caps; // ConnectorProvider 的 slug、能力判定与生成枚举互转。
pub use peer_origin::PeerOrigin;

pub const CHANNEL_CONFIG_INVALID: &str = "CHANNEL_CONFIG_INVALID";
const MAX_ACCOUNTS: usize = 16;
const MAX_ALLOWLIST: usize = 512;
const MAX_PEER_LABEL: usize = 128;
const MAX_MODEL_KEY: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorProvider {
    Webhook,
    Telegram,
    Lark,
    Dingtalk,
    /// 个人微信（腾讯官方 ClawBot 的 iLink 通道）。与企业微信是两回事，别混用一个槽位。
    Wechat,
    /// Discord Bot（Gateway WS + Bot Token）。
    Discord,
    /// QQ 官方机器人（OpenAPI v2，WebSocket 网关）；`account_id` 是 AppID。
    Qq,
    /// 企业微信智能机器人（API 模式长连接）。`account_id` 是 Bot ID。
    Wecom,
    /// Slack（Socket Mode）。凭据是 app-level 与 bot 两枚令牌，同槽位存 JSON。
    Slack,
}

/// 远端能对这台机器做到哪一步。
///
/// 远端消息弹不出桌面端的安全确认框——没人在机器前面点「允许」，所以远端轮次一律走无人
/// 值守的自动裁决：档内自动通过，档外立即拒绝。档位因此**就是**权限本身，由用户在接入时
/// 明确选择，而不是由 agent 临场判断。
///
/// 取值字面量与 sidecar `app.agent.services.unattended_policy` 的
/// `UNATTENDED_PROFILE_*` 常量一致（含连字符），全链路只有一套词汇：配置 → TS → 宿主
/// 请求 → sidecar 裁决。改这里必须同步改那边，否则会静默回落到最小档。
///
/// 变体按从严到宽声明，`Ord` 就是宽严顺序：两档取更严的一个用 `min`（命令行无人值守，
/// 见 `tui_bridge::turn_unattended`）。不要调换变体顺序。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type, Default,
)]
pub enum RemotePermission {
    /// 只读：读文件、检索记忆与联网查资料。不能执行命令、截屏、写盘。
    #[default]
    #[serde(rename = "read-only")]
    ReadOnly,
    /// 读 + 在项目内写文件。仍不能执行命令与截屏。
    #[serde(rename = "workspace-write")]
    WorkspaceWrite,
    /// 全量放行：等同于本人坐在机器前操作（含执行命令、截屏、读写任意文件）。
    #[serde(rename = "full")]
    Full,
}

impl RemotePermission {
    /// sidecar 请求里的 `unattended_profile` 取值。
    pub fn profile(self) -> &'static str {
        match self {
            Self::ReadOnly => "read-only",
            Self::WorkspaceWrite => "workspace-write",
            Self::Full => "full",
        }
    }

    /// [`Self::profile`] 的反向；不认识的词回 `None`（调用方决定报错还是回落最小档）。
    pub fn parse(text: &str) -> Option<Self> {
        [Self::ReadOnly, Self::WorkspaceWrite, Self::Full]
            .into_iter()
            .find(|permission| permission.profile() == text)
    }
}

/// 名单外的会话第一次来消息时怎么处理。
///
/// 默认自动：大多数渠道账号本身就只有本组织的人找得到（钉钉、飞书的企业内部机器人），让每个
/// 新群、新同事都先回设置页点一次允许，接入就卡在了用户看不见的地方。代价是谁能给机器人发
/// 消息谁就进得来——公开可搜的机器人（Telegram）应当改成手动。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "snake_case")]
pub enum PeerApproval {
    /// 直接写进名单并记下放行时间，这条消息照常处理。
    #[default]
    Auto,
    /// 记进待批准列表，等本机用户在设置页点允许。
    Manual,
}

/// 一个已放行的会话，以及它绑定到的项目。
///
/// `workspace_uuid` 为空表示不绑定任何项目，落到全局抽屉；绑定后该会话的对话归到对应
/// 项目下——项目可以是普通项目也可以是多项目联调组，两者在 `workspace` 表里是同一种
/// 东西（只有 `kind` 不同），所以这里不需要区分。
///
/// `label` 是用户自填的备注。provider 给的 `peer_id` 是 open_id 一类的不透明串，选会话时
/// 光看 ID 认不出对方是谁，而各家渠道都没有可靠且稳定的会话名可拉，所以这里让用户自己
/// 命名。为空表示没起名，UI 退回显示 `peer_id`。
///
/// `auto_approved_at`（毫秒）只由 [`PeerApproval::Auto`] 写入：设置页据此标出哪些会话不是
/// 本人点的允许，事后能逐个核对、删掉。
///
/// `origin` 见 [`PeerOrigin`]；缺省按手工加的处理，微信换号时不会被收回。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct PeerBinding {
    pub peer_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_uuid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_approved_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<PeerOrigin>,
}

impl PeerBinding {
    pub fn new(peer_id: String) -> Self {
        Self {
            peer_id,
            workspace_uuid: None,
            label: None,
            auto_approved_at: None,
            origin: None,
        }
    }
}

impl From<&str> for PeerBinding {
    fn from(peer_id: &str) -> Self {
        Self::new(peer_id.to_owned())
    }
}

// 旧配置里名单是裸字符串数组。带 `deny_unknown_fields` 的结构遇到形状不符会整份配置
// 反序列化失败，而这份配置里还有账号与凭据槽位——升级即"渠道配置凭空消失"。所以读侧
// 两种形状都认，写侧只写新形状。
impl<'de> Deserialize<'de> for PeerBinding {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Wire {
            Legacy(String),
            Bound {
                peer_id: String,
                #[serde(default)]
                workspace_uuid: Option<String>,
                #[serde(default)]
                label: Option<String>,
                #[serde(default)]
                auto_approved_at: Option<i64>,
                // 按字符串读：认不出的来源（如新版写的取值）按手工处理，不让整份配置读失败。
                #[serde(default)]
                origin: Option<String>,
            },
        }
        Ok(match Wire::deserialize(deserializer)? {
            Wire::Legacy(peer_id) => Self::new(peer_id),
            Wire::Bound {
                peer_id,
                workspace_uuid,
                label,
                auto_approved_at,
                origin,
            } => Self {
                peer_id,
                workspace_uuid: workspace_uuid.filter(|uuid| !uuid.trim().is_empty()),
                label: label.filter(|text| !text.trim().is_empty()),
                auto_approved_at,
                origin: origin.and_then(|raw| PeerOrigin::parse(&raw)),
            },
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(deny_unknown_fields)]
pub struct ConnectorAccountConfig {
    pub provider: ConnectorProvider,
    pub account_id: String,
    #[serde(default)]
    pub enabled: bool,
    /// 这个账号的远端权限档；缺省（老配置）按最小档只读。
    #[serde(default)]
    pub permission: RemotePermission,
    /// 允许 agent 把本机文件发到这个渠道去。
    ///
    /// 与 [`permission`](Self::permission) 是**两个方向**的授权，所以是独立开关：权限档管的
    /// 是"能不能改这台机器"，而发文件是反方向的外流——只读档一样能读遍工作区，再把文件发
    /// 进别人的 IM。默认关。
    #[serde(default)]
    pub allow_send_files: bool,
    /// 名单外的会话来消息时自动放行还是等手动；缺省（老配置）按自动。
    #[serde(default)]
    pub peer_approval: PeerApproval,
    #[serde(default)]
    pub outbound_peer_allowlist: Vec<PeerBinding>,
    /// 这个连接的对话用的模型；对话里 `!model` 选过的优先。
    ///
    /// 新建连接必须带（见 `account_commands::create_account`）；缺省只出现在这个字段之前建的
    /// 老连接上，前端据此提示去补。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
    /// 出站代理（http/https/socks5，不得带凭据）；为空跟随系统代理。见 [`super::proxy_url`]。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
}

impl ConnectorAccountConfig {
    /// 已配置的模型；空串按未配置处理。
    pub fn model(&self) -> Option<&str> {
        self.model_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
    }

    pub fn allows_peer(&self, peer_id: &str) -> bool {
        self.outbound_peer_allowlist
            .iter()
            .any(|binding| binding.peer_id == peer_id)
    }

    /// 该会话绑定的项目；未绑定或未放行都是 `None`。
    pub fn workspace_for(&self, peer_id: &str) -> Option<&str> {
        self.outbound_peer_allowlist
            .iter()
            .find(|binding| binding.peer_id == peer_id)
            .and_then(|binding| binding.workspace_uuid.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Default)]
#[serde(deny_unknown_fields)]
pub struct ChannelConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub accounts: Vec<ConnectorAccountConfig>,
}

impl ChannelConfig {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.accounts.len() > MAX_ACCOUNTS {
            return Err("too many connector accounts");
        }
        let mut accounts = HashSet::new();
        for account in &self.accounts {
            if account.account_id.trim().is_empty() || account.account_id.len() > 128 {
                return Err("invalid connector account id");
            }
            if !accounts.insert((account.provider, account.account_id.as_str())) {
                return Err("duplicate connector account");
            }
            if account.model_key.as_deref().is_some_and(|key| {
                let key = key.trim();
                key.is_empty() || key.len() > MAX_MODEL_KEY || key.eq_ignore_ascii_case("auto")
            }) {
                return Err("invalid connector model");
            }
            super::proxy_url::validate(account.proxy_url.as_deref())?;
            if account.outbound_peer_allowlist.len() > MAX_ALLOWLIST {
                return Err("connector outbound allowlist is too large");
            }
            if account.outbound_peer_allowlist.iter().any(|binding| {
                binding.peer_id.trim().is_empty()
                    || binding.peer_id.len() > 256
                    || binding
                        .workspace_uuid
                        .as_deref()
                        .is_some_and(|uuid| uuid.trim().is_empty() || uuid.len() > 128)
                    || binding
                        .label
                        .as_deref()
                        .is_some_and(|text| text.trim().is_empty() || text.len() > MAX_PEER_LABEL)
            }) {
                return Err("invalid connector outbound peer");
            }
            let mut peers = HashSet::new();
            if account
                .outbound_peer_allowlist
                .iter()
                .any(|binding| !peers.insert(binding.peer_id.as_str()))
            {
                return Err("duplicate connector outbound peer");
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
