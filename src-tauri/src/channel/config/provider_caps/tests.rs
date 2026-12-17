use super::*;

#[test]
fn slug_round_trips_for_every_provider() {
    for provider in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Lark,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
        ConnectorProvider::Discord,
        ConnectorProvider::Qq,
        ConnectorProvider::Wecom,
        ConnectorProvider::Slack,
    ] {
        assert_eq!(
            ConnectorProvider::from_slug(provider.slug()),
            Some(provider)
        );
    }
    assert_eq!(ConnectorProvider::from_slug("wecom-app"), None);
}

#[test]
fn provider_slugs_match_the_wire_enum() {
    // slug 同时是 keyring 槽位的一段：改了它等于让已录入的凭据全部找不回来。
    assert_eq!(ConnectorProvider::Webhook.slug(), "webhook");
    assert_eq!(ConnectorProvider::Telegram.slug(), "telegram");
    assert_eq!(ConnectorProvider::Lark.slug(), "lark");
    assert_eq!(ConnectorProvider::Dingtalk.slug(), "dingtalk");
    assert_eq!(ConnectorProvider::Wechat.slug(), "wechat");
    assert_eq!(ConnectorProvider::Discord.slug(), "discord");
    assert_eq!(ConnectorProvider::Qq.slug(), "qq");
    assert_eq!(ConnectorProvider::Wecom.slug(), "wecom");
    assert_eq!(ConnectorProvider::Slack.slug(), "slack");
}

#[test]
fn wire_providers_map_back_onto_the_config_enum() {
    use generated_inbound::ChannelProvider as Inbound;
    use generated_outbound::ChannelProvider as Outbound;
    // 三份枚举（配置 / 入站 / 出站）必须两两对上，否则某个渠道会永远匹配不到账号。
    for (inbound, outbound, expected) in [
        (
            Inbound::Webhook,
            Outbound::Webhook,
            ConnectorProvider::Webhook,
        ),
        (
            Inbound::Telegram,
            Outbound::Telegram,
            ConnectorProvider::Telegram,
        ),
        (Inbound::Lark, Outbound::Lark, ConnectorProvider::Lark),
        (
            Inbound::Dingtalk,
            Outbound::Dingtalk,
            ConnectorProvider::Dingtalk,
        ),
        (Inbound::Wechat, Outbound::Wechat, ConnectorProvider::Wechat),
        (
            Inbound::Discord,
            Outbound::Discord,
            ConnectorProvider::Discord,
        ),
        (Inbound::Qq, Outbound::Qq, ConnectorProvider::Qq),
        (Inbound::Wecom, Outbound::Wecom, ConnectorProvider::Wecom),
        (Inbound::Slack, Outbound::Slack, ConnectorProvider::Slack),
    ] {
        assert_eq!(ConnectorProvider::from(inbound), expected);
        assert_eq!(ConnectorProvider::from(outbound), expected);
    }
}

#[test]
fn slack_maps_onto_every_wire_enum() {
    use generated_inbound::ChannelProvider as Inbound;
    use generated_outbound::ChannelProvider as Outbound;
    use generated_provider_state::ChannelProvider as State;
    let slack = ConnectorProvider::Slack;
    assert_eq!(ConnectorProvider::from(Inbound::Slack), slack);
    assert_eq!(ConnectorProvider::from(Outbound::Slack), slack);
    assert_eq!(ConnectorProvider::from(State::Slack), slack);
    assert_eq!(Outbound::from(slack), Outbound::Slack);
    assert_eq!(slack.slug(), "slack");
}

#[test]
fn only_channels_that_can_render_typing_are_asked_for_it() {
    // 每一轮会为它多发两笔出站投递。发给看不见输入态的渠道，那两笔就是纯粹的噪声，
    // 还要在出站账本里各占一格。
    for shown in [
        ConnectorProvider::Wechat,
        ConnectorProvider::Telegram,
        ConnectorProvider::Lark,
        ConnectorProvider::Discord,
    ] {
        assert!(shown.supports_typing(), "{shown:?}");
    }
    for silent in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Qq,
        ConnectorProvider::Wecom,
        ConnectorProvider::Slack,
    ] {
        assert!(!silent.supports_typing(), "{silent:?}");
    }
}

#[test]
fn only_editable_channels_stream_replies() {
    // 流式靠改写已发出的消息；连接器里只有飞书、Discord、Slack（改写消息）与企业微信
    // （刷新同一个 stream id）实现了改写，其它渠道收到 edit 只会失败。
    assert!(ConnectorProvider::Lark.supports_streaming());
    assert!(ConnectorProvider::Discord.supports_streaming());
    assert!(ConnectorProvider::Wecom.supports_streaming());
    assert!(ConnectorProvider::Slack.supports_streaming());
    for other in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
        ConnectorProvider::Qq,
    ] {
        assert!(!other.supports_streaming(), "{other:?}");
    }
}

#[test]
fn placeholder_reply_only_where_typing_is_missing_but_edit_works() {
    assert!(ConnectorProvider::Slack.uses_placeholder_reply());
    // 飞书有表情代替输入态，再发占位就是两份“处理中”；Discord 有输入态。
    // 企业微信能流式也没有输入态，但占位路径没在它上面验证过，有意不纳入。
    for other in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Lark,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
        ConnectorProvider::Discord,
        ConnectorProvider::Qq,
        ConnectorProvider::Wecom,
    ] {
        assert!(!other.uses_placeholder_reply(), "{other:?}");
    }
}

#[test]
fn public_bot_channels_never_auto_admit_new_sessions() {
    assert!(!ConnectorProvider::Discord.allows_auto_peer_approval());
    assert!(!ConnectorProvider::Wecom.allows_auto_peer_approval());
    assert!(!ConnectorProvider::Slack.allows_auto_peer_approval());
    for internal in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Lark,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
        ConnectorProvider::Qq,
    ] {
        assert!(internal.allows_auto_peer_approval(), "{internal:?}");
    }
}

#[test]
fn qq_respects_an_account_set_to_auto_approval() {
    // QQ 只是向导默认手动；账号设成自动时不被强制待审（与 Discord 不同）。
    assert!(ConnectorProvider::Qq.allows_auto_peer_approval());
}

#[test]
fn wecom_strangers_always_wait_for_manual_approval() {
    // 可见范围常是全公司，自动放行等于把机器交给整个企业。
    assert!(!ConnectorProvider::Wecom.allows_auto_peer_approval());
    for other in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Lark,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
    ] {
        assert!(other.allows_auto_peer_approval(), "{other:?}");
    }
}

#[test]
fn only_lark_reports_mention_and_bot_actor_from_the_static_table() {
    // 失败即关闭只对这张表里的渠道生效；其余渠道群消息不带 mentioned 时仍照常跑。
    assert!(ConnectorProvider::Lark.reports_mention());
    assert!(ConnectorProvider::Lark.account_id_is_bot_actor());
    for other in [
        ConnectorProvider::Webhook,
        ConnectorProvider::Telegram,
        ConnectorProvider::Dingtalk,
        ConnectorProvider::Wechat,
        ConnectorProvider::Discord,
        ConnectorProvider::Qq,
        ConnectorProvider::Wecom,
        ConnectorProvider::Slack,
    ] {
        assert!(!other.reports_mention(), "{other:?}");
        assert!(!other.account_id_is_bot_actor(), "{other:?}");
    }
}

#[test]
fn workspace_wide_channels_never_auto_approve_strangers() {
    // 工作区里谁都能 @ 机器人或私聊它：自动放行等于把本机交给整个工作区。
    assert!(!ConnectorProvider::Slack.allows_auto_peer_approval());
    assert!(ConnectorProvider::Lark.allows_auto_peer_approval());
    assert!(ConnectorProvider::Telegram.allows_auto_peer_approval());
}

#[test]
fn only_qr_issued_credentials_offer_qr_login() {
    let qr: Vec<_> = ConnectorProvider::ALL
        .into_iter()
        .filter(|provider| provider.supports_qr_login())
        .collect();
    assert_eq!(qr, vec![ConnectorProvider::Wechat]);
}

#[test]
fn the_provider_list_covers_every_slug_once() {
    let mut slugs: Vec<_> = ConnectorProvider::ALL.iter().map(|p| p.slug()).collect();
    slugs.sort_unstable();
    slugs.dedup();
    assert_eq!(slugs.len(), ConnectorProvider::ALL.len());
    for provider in ConnectorProvider::ALL {
        assert_eq!(
            ConnectorProvider::from_slug(provider.slug()),
            Some(provider)
        );
    }
}
