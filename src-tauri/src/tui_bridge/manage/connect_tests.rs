use super::*;
use crate::channel::config::ConnectorProvider;

/// 本族全部方法名（和 `protocol_connect::methods` 一一对应，新增方法时这里一起加）。
const ALL_METHODS: &[&str] = &[
    methods::CONNECT_OVERVIEW,
    methods::CHANNEL_LIST,
    methods::CHANNEL_ACCOUNT_SET_ENABLED,
    methods::CHANNEL_ACCOUNT_CREATE,
    methods::CHANNEL_ACCOUNT_DELETE,
    methods::CHANNEL_CONNECTOR_START,
    methods::CHANNEL_CONNECTOR_STOP,
    methods::CHANNEL_PEERS_PENDING,
    methods::CHANNEL_PEERS_APPROVE,
    methods::CHANNEL_PEERS_IGNORE,
    methods::CHANNEL_LOGIN_START,
    methods::CHANNEL_LOGIN_POLL,
    methods::CHANNEL_LOGIN_FINISH,
    methods::CHANNEL_LOGIN_CANCEL,
    methods::PLUGIN_LIST,
    methods::PLUGIN_ENABLE,
    methods::PLUGIN_DISABLE,
    methods::PLUGIN_UNINSTALL,
    methods::PLUGIN_INSTALL_PREVIEW,
    methods::PLUGIN_INSTALL,
    methods::CHANNEL_MASTER_SET,
    methods::CHANNEL_ACCOUNT_UPDATE,
    methods::CHANNEL_ACCOUNT_SET_SECRET,
    methods::CHANNEL_CONNECTOR_RESTART,
    methods::CHANNEL_DIAGNOSTICS,
];

fn mentions_provider(text: &str) -> bool {
    ConnectorProvider::ALL
        .iter()
        .any(|provider| text.contains(provider.slug()))
}

#[test]
fn every_method_falls_under_a_routed_prefix() {
    for method in ALL_METHODS {
        assert!(
            METHOD_PREFIXES
                .iter()
                .any(|prefix| method.starts_with(prefix)),
            "{method} 不在本族前缀里，manage 不会转进来"
        );
    }
}

#[test]
fn method_names_are_unique() {
    let mut seen = std::collections::HashSet::new();
    for method in ALL_METHODS {
        assert!(seen.insert(*method), "{method} 重复");
    }
}

#[test]
fn oauth_methods_are_not_claimed_here() {
    for method in ALL_METHODS {
        assert!(
            !method.starts_with("plugin.oauth."),
            "{method} 归 oauth 分派"
        );
    }
}

#[test]
fn capabilities_and_methods_never_name_a_provider() {
    for capability in capabilities() {
        assert!(
            !mentions_provider(capability),
            "能力串 {capability} 带了渠道名"
        );
    }
    for method in ALL_METHODS {
        assert!(!mentions_provider(method), "方法名 {method} 带了渠道名");
    }
    for code in [
        crate::tui_bridge::protocol::connect::codes::PLUGIN_PACKAGE_INVALID,
        crate::tui_bridge::protocol::connect::codes::MANAGE_STALE,
        crate::tui_bridge::protocol::connect::codes::CHANNEL_LOGIN_UNSUPPORTED,
    ] {
        assert!(
            !mentions_provider(&code.to_lowercase()),
            "错误码 {code} 带了渠道名"
        );
    }
}

#[test]
fn capabilities_are_unique_and_complete() {
    let caps = capabilities();
    let unique: std::collections::HashSet<_> = caps.iter().collect();
    assert_eq!(unique.len(), caps.len());
    for expected in [
        "connect.overview",
        "channel.manage",
        "channel.login",
        "plugin.manage",
        "plugin.install",
    ] {
        assert!(caps.contains(&expected), "缺能力串 {expected}");
    }
}
