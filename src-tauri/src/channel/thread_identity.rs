//! 渠道会话 → 对话 id 与标题的派生规则。
//!
//! 三个纯函数加一组不变式，从帧处理循环里分出来单放：它们决定的是"同一个人下次进来还认不
//! 认得他"，而那件事的正确性只由这几条不变式保证（确定性、provider 可读回、与桌面端 id 空间
//! 不相交）。
use super::config::ConnectorProvider;

/// 对话标题的字符上限；与前端重命名输入的 `THREAD_TITLE_MAX_LENGTH` 同阶。
const TITLE_MAX_CHARS: usize = 60;

/// 渠道会话对话 id 的固定前缀（与 sidecar `CHANNEL_THREAD_PREFIX` 一致）。带本人身份的 CLI / MCP
/// 闸门（`cli::identity_gate`）据此把渠道会话当外部会话。
pub(crate) const THREAD_ID_PREFIX: &str = "channel-";

/// 首条入站消息 → 对话标题。
///
/// 渠道消息可能是一整段话，整段塞进标题会把侧栏挤爆；换行同理，侧栏是单行的。
pub(super) fn thread_title(text: &str) -> String {
    let flattened = text.split_whitespace().collect::<Vec<_>>().join(" ");
    flattened.chars().take(TITLE_MAX_CHARS).collect()
}

/// 匿名身份 → 该会话的对话 id 前缀。
///
/// provider 编进 id：侧栏要据此画渠道图标，而 digest 不可逆，光看它分不出是哪家。
/// `:` 换成 `-` 保持 id 可读，且与桌面端 `thread-<ts>` 的形状不冲突。
pub(super) fn thread_prefix(provider: ConnectorProvider, opaque_subject: &str) -> String {
    format!(
        "{THREAD_ID_PREFIX}{}-{}",
        provider.slug(),
        opaque_subject
            .trim_start_matches("channel:")
            .replace(':', "-")
    )
}

/// 入站 / 出站的 provider 枚举各自独立生成，回复要显式换一次。
pub(super) fn outbound_provider(
    provider: super::generated_inbound::ChannelProvider,
) -> super::generated_outbound::ChannelProvider {
    use super::generated_inbound::ChannelProvider as Inbound;
    use super::generated_outbound::ChannelProvider as Outbound;
    match provider {
        Inbound::Webhook => Outbound::Webhook,
        Inbound::Telegram => Outbound::Telegram,
        Inbound::Lark => Outbound::Lark,
        Inbound::Dingtalk => Outbound::Dingtalk,
        Inbound::Wechat => Outbound::Wechat,
        Inbound::Discord => Outbound::Discord,
        Inbound::Qq => Outbound::Qq,
        Inbound::Wecom => Outbound::Wecom,
        Inbound::Slack => Outbound::Slack,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_prefix_is_deterministic_and_carries_the_provider() {
        let first = thread_prefix(ConnectorProvider::Lark, "channel:abcdef");
        assert_eq!(first, "channel-lark-abcdef");
        // 同一个人两次进来必须落到同一条对话，否则渠道对话没有上下文。
        assert_eq!(
            first,
            thread_prefix(ConnectorProvider::Lark, "channel:abcdef")
        );
        assert_ne!(
            first,
            thread_prefix(ConnectorProvider::Lark, "channel:123456")
        );
        // provider 必须能从 id 里读回来：侧栏图标只有这一条线索。
        assert_ne!(
            first,
            thread_prefix(ConnectorProvider::Telegram, "channel:abcdef")
        );
    }

    #[test]
    fn title_is_a_single_bounded_line() {
        let long = "第一行\n第二行  带 空格".to_owned() + &"啊".repeat(200);
        let title = thread_title(&long);
        assert!(!title.contains('\n'), "侧栏是单行的，标题不能带换行");
        assert_eq!(title.chars().count(), TITLE_MAX_CHARS);
        assert_eq!(thread_title("  你好  "), "你好");
    }

    #[test]
    fn thread_prefix_never_collides_with_desktop_thread_ids() {
        // 桌面端新建的对话是 `thread-<毫秒>`；两套 id 空间不能有交集，
        // 否则远端对话会挤进桌面对话的位置（或反过来）。
        let prefix = thread_prefix(ConnectorProvider::Dingtalk, "channel:abc");
        assert!(prefix.starts_with("channel-"));
        assert!(!prefix.starts_with("thread-"));
    }
}
