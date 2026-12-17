//! 设置页整份提交名单时的来源归一（`ChannelConfig::adopt_stored_peer_origins`），以及它对
//! 换号收回的影响：编辑过的扫码条目转手工、换号保留；没改动的照删；前端给的来源一律不认。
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

fn with_origin(peer_id: &str, origin: Option<PeerOrigin>) -> PeerBinding {
    PeerBinding {
        origin,
        ..PeerBinding::new(peer_id.to_owned())
    }
}

fn origin_of(config: &ChannelConfig, peer_id: &str) -> Option<PeerOrigin> {
    config.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .find(|peer| peer.peer_id == peer_id)
        .expect("peer listed")
        .origin
}

fn peer_ids(config: &ChannelConfig) -> Vec<&str> {
    config.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .map(|peer| peer.peer_id.as_str())
        .collect()
}

/// 设置页提交 `submitted`，宿主按 `stored` 归一来源后存下。
fn save_from_ui(stored: &ChannelConfig, mut submitted: ChannelConfig) -> (ChannelConfig, usize) {
    let converted = submitted.adopt_stored_peer_origins(stored);
    (submitted, converted)
}

/// 「替换」换号：原扫码人 OWNER 换成 STRANGER。
fn replace(config: &ChannelConfig) -> (ChannelConfig, usize) {
    let mut next = reauthorized_config(config, ACCOUNT, STRANGER, None).expect("known account");
    let dropped = drop_replaced_scanner(&mut next, ACCOUNT, Some(OWNER), STRANGER);
    (next, dropped)
}

fn edit_owner(stored: &ChannelConfig, edit: impl FnOnce(&mut PeerBinding)) -> ChannelConfig {
    let mut submitted = stored.clone();
    edit(&mut submitted.accounts[0].outbound_peer_allowlist[0]);
    submitted
}

#[test]
fn editing_the_label_of_an_auto_entry_makes_it_manual_and_survives_replace() {
    let stored = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let submitted = edit_owner(&stored, |peer| peer.label = Some("我的手机".to_owned()));
    let (saved, converted) = save_from_ui(&stored, submitted);
    assert_eq!(converted, 1);
    assert_eq!(origin_of(&saved, OWNER), Some(PeerOrigin::Manual));
    let (next, dropped) = replace(&saved);
    assert_eq!(dropped, 0);
    assert_eq!(peer_ids(&next), vec![OWNER, STRANGER]);
}

#[test]
fn changing_the_workspace_of_an_auto_entry_makes_it_manual_and_survives_replace() {
    let stored = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let submitted = edit_owner(&stored, |peer| {
        peer.workspace_uuid = Some("ws-1".to_owned());
    });
    let (saved, converted) = save_from_ui(&stored, submitted);
    assert_eq!(converted, 1);
    assert_eq!(origin_of(&saved, OWNER), Some(PeerOrigin::Manual));
    let (_, dropped) = replace(&saved);
    assert_eq!(dropped, 0);
}

#[test]
fn an_unchanged_auto_entry_stays_auto_and_is_still_dropped_on_replace() {
    let stored = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (saved, converted) = save_from_ui(&stored, stored.clone());
    assert_eq!(converted, 0);
    assert_eq!(saved, stored);
    let (next, dropped) = replace(&saved);
    assert_eq!(dropped, 1);
    assert_eq!(peer_ids(&next), vec![STRANGER]);
}

#[test]
fn the_ui_cannot_mark_a_new_entry_as_auto_scanned() {
    let stored = account(vec![]);
    let submitted = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (saved, converted) = save_from_ui(&stored, submitted);
    assert_eq!(converted, 0);
    assert_eq!(origin_of(&saved, OWNER), None);
    let (_, dropped) = replace(&saved);
    assert_eq!(dropped, 0);
}

#[test]
fn the_ui_cannot_turn_a_manual_entry_into_auto_scan() {
    let stored = account(vec![with_origin(OWNER, Some(PeerOrigin::Manual))]);
    let submitted = edit_owner(&stored, |peer| peer.origin = Some(PeerOrigin::AutoScan));
    let (saved, _) = save_from_ui(&stored, submitted);
    assert_eq!(origin_of(&saved, OWNER), Some(PeerOrigin::Manual));
    let (_, dropped) = replace(&saved);
    assert_eq!(dropped, 0);
}

#[test]
fn a_stored_entry_without_origin_stays_without_origin() {
    let stored = account(vec![with_origin(OWNER, None), with_origin(FRIEND, None)]);
    let mut submitted = edit_owner(&stored, |peer| peer.origin = Some(PeerOrigin::AutoScan));
    submitted.accounts[0].outbound_peer_allowlist[1].label = Some("朋友".to_owned());
    let (saved, converted) = save_from_ui(&stored, submitted);
    assert_eq!(converted, 0);
    assert_eq!(origin_of(&saved, OWNER), None);
    assert_eq!(origin_of(&saved, FRIEND), None);
}

#[test]
fn entries_are_matched_by_account_and_peer_id() {
    // 已存的 auto_scan 条目挂在别的账号下：本账号同名会话不能借来这个来源。
    let mut stored = account(vec![]);
    stored.accounts[0].account_id = "other-bot".to_owned();
    stored.accounts[0]
        .outbound_peer_allowlist
        .push(PeerBinding::auto_scanned(OWNER.to_owned()));
    let submitted = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (saved, _) = save_from_ui(&stored, submitted);
    assert_eq!(origin_of(&saved, OWNER), None);
}

#[test]
fn host_written_auto_entries_are_kept_by_the_reauth_path() {
    // 宿主重扫补人不走设置页的归一，新扫码人照常写成 auto_scan。
    let stored = account(vec![PeerBinding::auto_scanned(OWNER.to_owned())]);
    let (next, _) = replace(&stored);
    assert_eq!(origin_of(&next, STRANGER), Some(PeerOrigin::AutoScan));
}
