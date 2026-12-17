use super::*;
use crate::channel::config::{ConnectorAccountConfig, PeerBinding};

fn binding(thread: &str, peer: &str, senders: &[&str]) -> FocusBinding {
    FocusBinding {
        thread_key: thread.to_owned(),
        provider: ConnectorProvider::Dingtalk,
        account_id: "bot".to_owned(),
        peer_id: peer.to_owned(),
        senders: senders.iter().map(|s| (*s).to_owned()).collect(),
    }
}

fn sender(id: &str, name: Option<&str>, at: i64) -> FocusRemoteSender {
    FocusRemoteSender {
        id: id.to_owned(),
        name: name.map(str::to_owned),
        last_at_ms: at,
    }
}

fn key(peer: &str) -> PeerKey {
    peer_key(ConnectorProvider::Dingtalk, "bot", peer)
}

#[test]
fn unbound_peers_keep_the_normal_remote_chat() {
    let mut relay = FocusRelay::default();
    assert_eq!(
        relay.route(key("g1"), sender("u1", None, 1)),
        Relay::NotBound
    );
}

#[test]
fn only_allowlisted_senders_reach_the_focus_thread() {
    let mut relay = FocusRelay::default();
    assert!(relay.bind(binding("t1", "g1", &["u1"])));
    assert_eq!(
        relay.route(key("g1"), sender("u1", None, 1)),
        Relay::Forward("t1".to_owned())
    );
    assert_eq!(relay.route(key("g1"), sender("u2", None, 2)), Relay::Ignore);
    assert_eq!(relay.route(key("g1"), sender("", None, 3)), Relay::Ignore);
}

#[test]
fn an_empty_allowlist_admits_everyone_in_the_peer() {
    let mut relay = FocusRelay::default();
    assert!(relay.bind(binding("t1", "g1", &[])));
    assert_eq!(
        relay.route(key("g1"), sender("anyone", None, 1)),
        Relay::Forward("t1".to_owned())
    );
}

#[test]
fn a_peer_belongs_to_one_focus_thread_and_unbind_restores_it() {
    let mut relay = FocusRelay::default();
    assert!(relay.bind(binding("t1", "g1", &[])));
    assert!(!relay.bind(binding("t2", "g1", &[])));
    assert!(relay.bind(binding("t1", "g1", &["u1"])));
    assert_eq!(
        relay.binding("t1").map(|b| b.senders),
        Some(vec!["u1".to_owned()])
    );
    assert!(relay.unbind("t1"));
    assert!(!relay.unbind("t1"));
    assert_eq!(
        relay.route(key("g1"), sender("u1", None, 1)),
        Relay::NotBound
    );
}

#[test]
fn recent_senders_are_newest_first_and_keep_a_known_name() {
    let mut relay = FocusRelay::default();
    relay.route(key("g1"), sender("u1", Some("张三"), 1));
    relay.route(key("g1"), sender("u2", None, 2));
    relay.route(key("g1"), sender("u1", None, 3));
    let recent = relay.recent_senders(&key("g1"));
    assert_eq!(recent[0], sender("u1", Some("张三"), 3));
    assert_eq!(recent[1].id, "u2");
    assert!(relay.recent_senders(&key("g2")).is_empty());
}

fn config(provider: ConnectorProvider, enabled: bool) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider,
            account_id: "bot".to_owned(),
            enabled,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: vec![PeerBinding::from("g1")],
            model_key: None,
            proxy_url: None,
        }],
    }
}

#[test]
fn binding_requires_an_enabled_account_an_allowlisted_peer_and_no_wechat() {
    let ok = config(ConnectorProvider::Dingtalk, true);
    assert!(validate(&ok, ConnectorProvider::Dingtalk, "bot", "g1", &[]).is_ok());
    assert!(validate(&ok, ConnectorProvider::Dingtalk, "bot", "g2", &[]).is_err());
    assert!(validate(&ok, ConnectorProvider::Lark, "bot", "g1", &[]).is_err());
    assert!(validate(
        &ok,
        ConnectorProvider::Dingtalk,
        "bot",
        "g1",
        &[" ".to_owned()]
    )
    .is_err());
    let disabled = config(ConnectorProvider::Dingtalk, false);
    assert!(validate(&disabled, ConnectorProvider::Dingtalk, "bot", "g1", &[]).is_err());
    let wechat = config(ConnectorProvider::Wechat, true);
    assert!(validate(&wechat, ConnectorProvider::Wechat, "bot", "g1", &[]).is_err());
}
