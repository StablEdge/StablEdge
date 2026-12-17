use super::*;

#[test]
fn legacy_string_allowlist_still_loads() {
    // 老配置里名单是裸字符串。读不动就等于升级后渠道配置连同凭据槽位一起消失。
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{
            "provider": "lark",
            "account_id": "cli_x",
            "enabled": true,
            "outbound_peer_allowlist": ["channel:abc"],
        }],
    }))
    .expect("legacy shape must stay readable");
    assert!(config.accounts[0].allows_peer("channel:abc"));
    assert_eq!(config.accounts[0].workspace_for("channel:abc"), None);
}

#[test]
fn bound_allowlist_round_trips_through_the_wire() {
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{
            "provider": "lark",
            "account_id": "cli_x",
            "enabled": true,
            "outbound_peer_allowlist": [
                {"peer_id": "channel:abc", "workspace_uuid": "ws-1"},
                {"peer_id": "channel:def", "workspace_uuid": null},
            ],
        }],
    }))
    .expect("bound shape must load");
    assert_eq!(
        config.accounts[0].workspace_for("channel:abc"),
        Some("ws-1")
    );
    assert_eq!(config.accounts[0].workspace_for("channel:def"), None);

    let reloaded: ChannelConfig =
        serde_json::from_value(serde_json::to_value(&config).expect("serialize")).expect("reload");
    assert_eq!(reloaded, config);
}

#[test]
fn accounts_without_an_approval_field_admit_new_sessions_automatically() {
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{"provider": "dingtalk", "account_id": "ding_x", "enabled": true}],
    }))
    .expect("config without peer_approval must load");
    assert_eq!(config.accounts[0].peer_approval, PeerApproval::Auto);
    let manual: PeerApproval = serde_json::from_value(serde_json::json!("manual")).expect("manual");
    assert_eq!(manual, PeerApproval::Manual);
}

#[test]
fn auto_approval_time_survives_a_reload_and_is_absent_for_manual_sessions() {
    let mut auto = PeerBinding::new("cid-group".into());
    auto.auto_approved_at = Some(1_760_000_000_000);
    assert_eq!(
        serde_json::to_value(&auto).expect("serialize")["auto_approved_at"],
        1_760_000_000_000_i64
    );
    let reloaded: PeerBinding =
        serde_json::from_value(serde_json::to_value(&auto).expect("serialize")).expect("reload");
    assert_eq!(reloaded, auto);
    let manual = serde_json::to_value(PeerBinding::new("cid-dm".into())).expect("serialize");
    assert!(manual.get("auto_approved_at").is_none());
}

#[test]
fn accounts_without_a_permission_field_stay_read_only() {
    // 老配置没有这个字段。默认必须落在最小档：默认放行等于所有既有账号在升级后
    // 突然能执行命令。
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{"provider": "lark", "account_id": "cli_x", "enabled": true}],
    }))
    .expect("config without permission must load");
    assert_eq!(config.accounts[0].permission, RemotePermission::ReadOnly);
}

#[test]
fn permission_wire_values_match_the_sidecar_profiles() {
    // 字面量是跨端约定（sidecar `unattended_policy` 的档位常量），不是内部命名。
    for (permission, wire) in [
        (RemotePermission::ReadOnly, "read-only"),
        (RemotePermission::WorkspaceWrite, "workspace-write"),
        (RemotePermission::Full, "full"),
    ] {
        assert_eq!(serde_json::to_value(permission).unwrap(), wire);
        assert_eq!(permission.profile(), wire);
        let parsed: RemotePermission = serde_json::from_value(wire.into()).unwrap();
        assert_eq!(parsed, permission);
    }
}

#[test]
fn peer_labels_load_without_breaking_unlabelled_entries() {
    // 备注是后加的字段：没有它的旧条目必须仍然可读，界面那边才好退回显示 peer_id。
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{
            "provider": "lark",
            "account_id": "cli_x",
            "enabled": true,
            "outbound_peer_allowlist": [
                {"peer_id": "channel:abc", "label": "运维群"},
                {"peer_id": "channel:def"},
                // 空白备注等于没起名，不该让 UI 显示一串空格。
                {"peer_id": "channel:ghi", "label": "   "},
            ],
        }],
    }))
    .expect("labelled shape must load");
    let peers = &config.accounts[0].outbound_peer_allowlist;
    assert_eq!(peers[0].label.as_deref(), Some("运维群"));
    assert_eq!(peers[1].label, None);
    assert_eq!(peers[2].label, None);
    assert_eq!(config.validate(), Ok(()));

    let reloaded: ChannelConfig =
        serde_json::from_value(serde_json::to_value(&config).expect("serialize")).expect("reload");
    assert_eq!(reloaded, config);
}

#[test]
fn oversized_peer_labels_are_rejected() {
    let mut binding = PeerBinding::new("channel:abc".to_owned());
    binding.label = Some("x".repeat(MAX_PEER_LABEL + 1));
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: "cli_x".to_owned(),
            enabled: true,
            permission: RemotePermission::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: vec![binding],
            model_key: None,
            proxy_url: None,
        }],
    };
    assert_eq!(config.validate(), Err("invalid connector outbound peer"));
}

#[test]
fn duplicate_peers_are_rejected() {
    // 同一会话出现两次时"绑到哪个项目"没有答案，只能在入口拒掉。
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: "cli_x".to_owned(),
            enabled: true,
            permission: RemotePermission::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: vec!["channel:abc".into(), "channel:abc".into()],
            model_key: None,
            proxy_url: None,
        }],
    };
    assert_eq!(
        config.validate(),
        Err("duplicate connector outbound peer"),
        "duplicate peers must not survive validation"
    );
}

#[test]
fn connection_model_loads_legacy_and_rejects_placeholders() {
    // 老连接没有这个字段，必须仍能加载（卡片会提示去设置），而不是整份配置读挂。
    let mut config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{"provider": "lark", "account_id": "cli_x", "enabled": true}],
    }))
    .expect("config without model must load");
    assert_eq!(config.accounts[0].model(), None);
    assert_eq!(config.validate(), Ok(()));

    config.accounts[0].model_key = Some("deepseek-flash".to_owned());
    assert_eq!(config.accounts[0].model(), Some("deepseek-flash"));
    assert_eq!(config.validate(), Ok(()));

    for bad in ["", "  ", "auto", &"x".repeat(MAX_MODEL_KEY + 1)] {
        config.accounts[0].model_key = Some(bad.to_owned());
        assert_eq!(config.validate(), Err("invalid connector model"), "{bad:?}");
    }
}

#[test]
fn proxy_url_is_optional_round_trips_and_is_validated() {
    // 老配置没有这个字段；带 deny_unknown_fields 的结构也必须认得新字段。
    let mut config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{
            "provider": "discord",
            "account_id": "app_1",
            "enabled": true,
            "proxy_url": "socks5://127.0.0.1:1080",
        }],
    }))
    .expect("proxy shape must load");
    assert_eq!(config.validate(), Ok(()));
    let reloaded: ChannelConfig =
        serde_json::from_value(serde_json::to_value(&config).expect("serialize")).expect("reload");
    assert_eq!(reloaded, config);

    config.accounts[0].proxy_url = None;
    let wire = serde_json::to_value(&config).expect("serialize");
    assert!(wire["accounts"][0].get("proxy_url").is_none());

    config.accounts[0].proxy_url = Some("http://u:p@127.0.0.1:7890".to_owned());
    assert_eq!(
        config.validate(),
        Err(crate::channel::proxy_url::PROXY_URL_REJECTED)
    );
}
