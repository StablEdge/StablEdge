//! 渠道 provider 的身份（slug）、能力判定，以及与各份生成枚举之间的互转。
//!
//! 每接一个渠道都要在这里补齐一整组分支；集中在一个文件里，漏一处时编译器的穷举检查
//! 和 `provider_caps/tests.rs` 能在同一处把它揪出来。

use super::ConnectorProvider;
use crate::channel::{generated_inbound, generated_outbound, generated_provider_state};

impl ConnectorProvider {
    /// wire slug；与 `channel-v1` 的 provider 枚举同口径，也是 keyring 槽位的一段。
    ///
    /// 变体名故意写成 `Dingtalk` 而不是 `DingTalk`：`rename_all = "snake_case"` 会把后者
    /// 序列化成 `ding_talk`，于是配置里存一种拼法、协议里走另一种，日后必然对不上。
    pub fn slug(self) -> &'static str {
        match self {
            Self::Webhook => "webhook",
            Self::Telegram => "telegram",
            Self::Lark => "lark",
            Self::Dingtalk => "dingtalk",
            Self::Wechat => "wechat",
            Self::Discord => "discord",
            Self::Qq => "qq",
            Self::Wecom => "wecom",
            Self::Slack => "slack",
        }
    }

    pub fn from_slug(slug: &str) -> Option<Self> {
        match slug {
            "webhook" => Some(Self::Webhook),
            "telegram" => Some(Self::Telegram),
            "lark" => Some(Self::Lark),
            "dingtalk" => Some(Self::Dingtalk),
            "wechat" => Some(Self::Wechat),
            "discord" => Some(Self::Discord),
            "qq" => Some(Self::Qq),
            "wecom" => Some(Self::Wecom),
            "slack" => Some(Self::Slack),
            _ => None,
        }
    }

    /// 这个渠道能不能显示"正在处理"。飞书没有输入态，由连接器改成在对方那条消息上挂表情。
    ///
    /// 只对能显示的渠道发这个信号：远端一轮常跑一分钟以上，对面在此期间看到的是一片安静，
    /// 有输入态才知道消息进来了。发给不支持的渠道则是纯粹的无效投递——连接器会把它空转掉，
    /// 但出站账本仍要为它记两笔。
    pub fn supports_typing(self) -> bool {
        matches!(
            self,
            Self::Wechat | Self::Lark | Self::Telegram | Self::Discord
        )
    }

    /// 回复能不能边生成边改写同一条消息（见 [`crate::channel::stream_reply`]）。
    pub fn supports_streaming(self) -> bool {
        matches!(self, Self::Lark | Self::Discord | Self::Wecom | Self::Slack)
    }

    /// 一轮开始时先发一条占位消息、之后改写它（见 [`crate::channel::placeholder_reply`]）。
    ///
    /// 给没有输入态、但能改写消息的渠道用：对面立刻看到“处理中”，而不是一分钟的安静。
    ///
    /// 显式白名单，不按"能流式且无输入态"推导：企业微信同样满足这两条，但它的流式刷新
    /// 绑在回调 stream id 上，占位路径没在它上面验证过，有意不纳入（留到后续再评估）。
    pub fn uses_placeholder_reply(self) -> bool {
        matches!(self, Self::Slack)
    }

    /// 账号设成 [`super::PeerApproval::Auto`] 时，新会话能不能真的自动进名单。
    ///
    /// 自动放行的前提是"找得到机器人的人都是自己人"（企业内部机器人）。公开服务器里的
    /// Bot 谁都能私信、谁都能拉进群，这个前提不成立，所以这类渠道无视账号设置、一律待审。
    ///
    /// 企业微信机器人能被任何同事拉进任何群，可见范围又常常是全公司；自动放行等于
    /// 把这台机器交给整个企业，所以同样强制待审。
    ///
    /// 工作区级平台（Slack）上，频道里任何成员都能 @ 机器人、工作区里任何人都能私聊它，
    /// 自动放行等于把本机交给整个工作区，所以陌生用户与陌生频道一律进待审。
    ///
    /// QQ 不在此列：向导给新账号默认手动放行（`channelCatalog` 的 `newAccount`），用户可以
    /// 在账号详情里自己改成自动，这里尊重该设置。
    pub fn allows_auto_peer_approval(self) -> bool {
        !matches!(self, Self::Discord | Self::Wecom | Self::Slack)
    }

    /// 群消息里"是否 @ 了本机器人"由连接器可靠上报（`message.mentioned`）的渠道。
    ///
    /// 为真时群消息缺这个字段（连接器没取到机器人身份）按没 @ 处理、不跑远端对话：飞书开了
    /// `im:message.group_msg`（离线补拉要用）后，长连接会推群里的全部消息，不能靠"只订阅了 @"
    /// 这个隐含前提。只认这张静态表、不信连接器运行时自报——连接器是这对进程里不可信的一半。
    /// 其余渠道保持原口径：只有显式的 `false` 才不跑。
    pub fn reports_mention(self) -> bool {
        matches!(self, Self::Lark)
    }

    /// 入站 `sender.id` 与本账号 `account_id` 同值即本机器人自己：飞书的账号 id 就是 app_id，
    /// 机器人发送者的 actor 也取 app_id。连接器已丢弃这类消息，宿主再兜一层防死循环。
    pub fn account_id_is_bot_actor(self) -> bool {
        matches!(self, Self::Lark)
    }

    /// 能不能扫码接入 / 重新扫码授权（凭据由扫码换来，不用手填）。终端连接中心据此决定
    /// 新建向导走扫码还是填凭据，不按渠道名分支。
    pub fn supports_qr_login(self) -> bool {
        matches!(self, Self::Wechat)
    }

    /// 全部渠道（目录顺序）：终端连接中心列出可新建的渠道及各自能力。
    pub const ALL: [Self; 9] = [
        Self::Webhook,
        Self::Telegram,
        Self::Lark,
        Self::Dingtalk,
        Self::Wechat,
        Self::Discord,
        Self::Qq,
        Self::Wecom,
        Self::Slack,
    ];
}

// 入站与出站的 provider 是两份独立生成的枚举（各自跟着自己的 schema 走），配置里还有
// 第三份。转换集中在这里：分散成 match 的话，每加一个渠道都要在裁决、配对、回复三处
// 各改一遍，漏一处的表现是"某个渠道永远匹配不到账号"，而编译器不会提醒。
impl From<generated_inbound::ChannelProvider> for ConnectorProvider {
    fn from(provider: generated_inbound::ChannelProvider) -> Self {
        use generated_inbound::ChannelProvider as Inbound;
        match provider {
            Inbound::Webhook => Self::Webhook,
            Inbound::Telegram => Self::Telegram,
            Inbound::Lark => Self::Lark,
            Inbound::Dingtalk => Self::Dingtalk,
            Inbound::Wechat => Self::Wechat,
            Inbound::Discord => Self::Discord,
            Inbound::Qq => Self::Qq,
            Inbound::Wecom => Self::Wecom,
            Inbound::Slack => Self::Slack,
        }
    }
}

impl From<ConnectorProvider> for generated_outbound::ChannelProvider {
    fn from(provider: ConnectorProvider) -> Self {
        use generated_outbound::ChannelProvider as Outbound;
        match provider {
            ConnectorProvider::Webhook => Outbound::Webhook,
            ConnectorProvider::Telegram => Outbound::Telegram,
            ConnectorProvider::Lark => Outbound::Lark,
            ConnectorProvider::Dingtalk => Outbound::Dingtalk,
            ConnectorProvider::Wechat => Outbound::Wechat,
            ConnectorProvider::Discord => Outbound::Discord,
            ConnectorProvider::Qq => Outbound::Qq,
            ConnectorProvider::Wecom => Outbound::Wecom,
            ConnectorProvider::Slack => Outbound::Slack,
        }
    }
}

impl From<generated_outbound::ChannelProvider> for ConnectorProvider {
    fn from(provider: generated_outbound::ChannelProvider) -> Self {
        use generated_outbound::ChannelProvider as Outbound;
        match provider {
            Outbound::Webhook => Self::Webhook,
            Outbound::Telegram => Self::Telegram,
            Outbound::Lark => Self::Lark,
            Outbound::Dingtalk => Self::Dingtalk,
            Outbound::Wechat => Self::Wechat,
            Outbound::Discord => Self::Discord,
            Outbound::Qq => Self::Qq,
            Outbound::Wecom => Self::Wecom,
            Outbound::Slack => Self::Slack,
        }
    }
}

impl From<generated_provider_state::ChannelProvider> for ConnectorProvider {
    fn from(provider: generated_provider_state::ChannelProvider) -> Self {
        use generated_provider_state::ChannelProvider as State;
        match provider {
            State::Webhook => Self::Webhook,
            State::Telegram => Self::Telegram,
            State::Lark => Self::Lark,
            State::Dingtalk => Self::Dingtalk,
            State::Wechat => Self::Wechat,
            State::Discord => Self::Discord,
            State::Qq => Self::Qq,
            State::Wecom => Self::Wecom,
            State::Slack => Self::Slack,
        }
    }
}

#[cfg(test)]
mod tests;
