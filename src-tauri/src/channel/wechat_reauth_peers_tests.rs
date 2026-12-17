use super::*;
use crate::channel::config::{PeerApproval, PeerOrigin, RemotePermission};

const ACCOUNT: &str = "old-bot@im.bot";
const OWNER: &str = "owner@im.wechat";
const STRANGER: &str = "stranger@im.wechat";
const FRIEND: &str = "friend@im.wechat";

fn account(peers: Vec<PeerBinding>) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Wechat,
            account_id: ACCOUNT.to_owned(),
            enabled: true,
            permission: RemotePermission::default(),
            allow_send_files: false,
            peer_approval: PeerApproval::Manual,
            outbound_peer_allowlist: peers,
            model_key: Some("kimi".to_owned()),
            proxy_url: None,
        }],
    }
}

fn manual(peer_id: &str) -> PeerBinding {
    PeerBinding {
        origin: Some(PeerOrigin::Manual),
        ..PeerBinding::new(peer_id.to_owned())
    }
}

fn peer_ids(config: &ChannelConfig) -> Vec<&str> {
    config.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .map(|peer| peer.peer_id.as_str())
        .collect()
}

/// 走一遍「替换」路径：补新扫码人 + 收回原扫码人自动条目。
fn replace(
    config: &ChannelConfig,
    previous: Option<&str>,
    scanner: &str,
) -> (ChannelConfig, usize) {
    let mut next = reauthorized_config(config, ACCOUNT, scanner, None).expect("known account");
    let dropped = drop_replaced_scanner(&mut next, ACCOUNT, previous, scanner);
    (next, dropped)
}

#[test]
fn replacing_drops_the_previous_scanners_auto_entry_but_keeps_manual_ones() {
    let config = account(vec![
        PeerBinding::auto_scanned(OWNER.to_owned()),
        manual(FRIEND),
    ]);
    let (next, dropped) = replace(&config, Some(OWNER), STRANGER);
    assert_eq!(dropped, 1);
    assert_eq!(peer_ids(&next), vec![FRIEND, STRANGER]);
}

#[test]
fn replacing_keeps_the_previous_scanner_when_the_user_added_them_by_hand() {
    let config = account(vec![manual(OWNER)]);
    let (next, dropped) = replace(&config, Some(OWNER), STRANGER);
    assert_eq!(dropped, 0);
    assert_eq!(peer_ids(&next), vec![OWNER, STRANGER]);
}

#[test]
fn the_same_scanner_rescanning_keeps_the_list() {
    let config = account(vec![
        PeerBinding::auto_scanned(OWNER.to_owned()),
        manual(FRIEND),
    ]);
    let (next, dropped) = replace(&config, Some(OWNER), OWNER);
    assert_eq!(dropped, 0);
    assert_eq!(
        next.accounts[0].outbound_peer_allowlist,
        config.accounts[0].outbound_peer_allowlist
    );
}

#[test]
fn choosing_add_new_never_runs_the_drop_and_keeps_the_list() {
    // 「新增」走建号入口：ReplaceMode::default() 不收回，原卡片名单只会多出新扫码人（若重用）。
    let config = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let mode = ReplaceMode::default();
    assert!(!mode.drop_previous_scanner);
    let next = reauthorized_config(&config, ACCOUNT, STRANGER, None).unwrap();
    assert_eq!(peer_ids(&next), vec![OWNER, STRANGER]);
}

#[test]
fn legacy_entries_without_an_origin_are_never_dropped() {
    let config: ChannelConfig = serde_json::from_value(serde_json::json!({
        "enabled": true,
        "accounts": [{
            "provider": "wechat",
            "account_id": ACCOUNT,
            "enabled": true,
            "outbound_peer_allowlist": [OWNER, {"peer_id": FRIEND}],
        }],
    }))
    .expect("legacy config must load");
    assert!(config.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .all(|peer| peer.origin.is_none() && !peer.is_auto_scanned()));
    let (next, dropped) = replace(&config, Some(OWNER), STRANGER);
    assert_eq!(dropped, 0);
    assert_eq!(peer_ids(&next), vec![OWNER, FRIEND, STRANGER]);
}

#[test]
fn an_unknown_previous_scanner_drops_nothing() {
    // 老版本凭据没记扫码人：认不出是谁，就不删。
    let config = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (next, dropped) = replace(&config, None, STRANGER);
    assert_eq!(dropped, 0);
    assert_eq!(peer_ids(&next), vec![OWNER, STRANGER]);
}

#[test]
fn the_new_scanner_is_added_as_an_auto_scan_entry() {
    let config = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (next, _) = replace(&config, Some(OWNER), STRANGER);
    let added = next.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .find(|peer| peer.peer_id == STRANGER)
        .expect("new scanner listed");
    assert!(added.is_auto_scanned());
    assert!(next.accounts[0].allows_peer(STRANGER));
    assert!(!next.accounts[0].allows_peer(OWNER));
}

#[test]
fn other_accounts_are_left_alone() {
    let config = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let mut next = config.clone();
    assert_eq!(
        drop_replaced_scanner(&mut next, "other-bot", Some(OWNER), STRANGER),
        0
    );
    assert_eq!(next, config);
}

#[test]
fn the_origin_survives_a_round_trip() {
    let auto = PeerBinding::auto_scanned(OWNER.to_owned());
    let wire = serde_json::to_value(&auto).expect("serialize");
    assert_eq!(wire["origin"], "auto_scan");
    let reloaded: PeerBinding = serde_json::from_value(wire).expect("reload");
    assert_eq!(reloaded, auto);

    let hand = manual(FRIEND);
    let wire = serde_json::to_value(&hand).expect("serialize");
    assert_eq!(wire["origin"], "manual");
    assert_eq!(serde_json::from_value::<PeerBinding>(wire).unwrap(), hand);

    let config = account(vec![auto, hand]);
    let text = serde_json::to_string(&config).expect("serialize config");
    let back: ChannelConfig = serde_json::from_str(&text).expect("reload config");
    assert_eq!(back, config);
    // 没有来源的条目不写这个字段，旧版读回来不受影响。
    let bare = serde_json::to_value(PeerBinding::new(OWNER.to_owned())).unwrap();
    assert!(bare.get("origin").is_none());
}

#[test]
fn an_unknown_origin_value_loads_as_manual() {
    let peer: PeerBinding =
        serde_json::from_value(serde_json::json!({"peer_id": OWNER, "origin": "future_kind"}))
            .expect("unknown origin must not break the config");
    assert_eq!(peer.origin, None);
    assert!(!peer.is_auto_scanned());
}

#[test]
fn the_account_digest_does_not_leak_the_id() {
    let digest = account_digest(ACCOUNT);
    assert_eq!(digest.len(), 12);
    assert!(!digest.contains("bot"));
    assert_eq!(digest, account_digest(ACCOUNT));
}
