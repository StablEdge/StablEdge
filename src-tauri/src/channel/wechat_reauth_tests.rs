use super::*;
use crate::channel::config::{PeerApproval, PeerBinding, RemotePermission};
use crate::security::credential_registry::{CredentialKind, CredentialLocator};
use std::cell::Cell;
use std::path::Path;

const OLD_ID: &str = "old-bot@im.bot";
const NEW_BOT_ID: &str = "new-bot@im.bot";
const OWNER: &str = "owner@im.wechat";
const STRANGER: &str = "stranger@im.wechat";
const PRINCIPAL: &str = "p2_00000000000000000000000000000001";
const USER_KEY: &str = "0123456789abcdef";

fn scope(root: &Path, principal: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".to_owned(),
        tenant_id: "tenant-a".to_owned(),
        principal_key: principal.to_owned(),
        storage_tenant_key: "tenant-a".to_owned(),
        storage_user_key: USER_KEY.to_owned(),
        hash_version: crate::security::principal::PRINCIPAL_HASH_VERSION_V1,
        user_id: "compat".to_owned(),
        user_hash: USER_KEY.to_owned(),
        user_root: root.to_path_buf(),
    }
}

fn configured_account() -> ConnectorAccountConfig {
    let mut bound = PeerBinding::new(OWNER.to_owned());
    bound.workspace_uuid = Some("ws-1".to_owned());
    bound.label = Some("boss".to_owned());
    ConnectorAccountConfig {
        provider: ConnectorProvider::Wechat,
        account_id: OLD_ID.to_owned(),
        enabled: false,
        permission: RemotePermission::default(),
        allow_send_files: true,
        peer_approval: PeerApproval::Manual,
        outbound_peer_allowlist: vec![bound],
        model_key: Some("kimi".to_owned()),
        proxy_url: None,
    }
}

fn config() -> ChannelConfig {
    ChannelConfig {
        enabled: false,
        accounts: vec![configured_account()],
    }
}

fn bot(user_id: &str) -> ConfirmedBot {
    ConfirmedBot {
        bot_id: NEW_BOT_ID.to_owned(),
        bot_token: "fresh-token".to_owned(),
        base_url: "https://idc.example".to_owned(),
        user_id: user_id.to_owned(),
    }
}

fn slot(scope: &AccountScopeSnapshot, account_id: &str) -> String {
    CredentialLocator::for_scope(
        scope,
        CredentialKind::Channel,
        ConnectorProvider::Wechat.slug(),
        account_id,
    )
    .unwrap()
    .keyring_key()
    .unwrap()
}

fn load(keyring: &ApiKeyStore, scope: &AccountScopeSnapshot) -> Option<String> {
    keyring
        .load_scoped_channel_secret(scope, &config(), ConnectorProvider::Wechat.slug(), OLD_ID)
        .unwrap()
}

#[test]
fn a_rescan_keeps_the_card_count_the_account_id_and_every_setting() {
    let next = reauthorized_config(&config(), OLD_ID, OWNER, None).expect("known account");
    assert_eq!(next.accounts.len(), 1);
    let account = &next.accounts[0];
    // 对话路由、任务引用、凭据槽位都挂在 account_id 上，它不能跟着新 bot id 变。
    assert_eq!(account.account_id, OLD_ID);
    let before = configured_account();
    assert_eq!(account.permission, before.permission);
    assert_eq!(account.model_key, before.model_key);
    assert_eq!(account.allow_send_files, before.allow_send_files);
    assert_eq!(account.peer_approval, before.peer_approval);
    // 已放行的会话（含绑定的项目和备注）原样保留，扫码人已在名单里就不重复加。
    assert_eq!(
        account.outbound_peer_allowlist,
        before.outbound_peer_allowlist
    );
    assert!(account.enabled);
    assert!(next.enabled);
}

/// 入站对话 id 的完整派生链：provider + account_id + sender → 匿名身份 → 对话 id 前缀。
fn thread_id_for(account: &ConnectorAccountConfig, sender: &str) -> String {
    use crate::channel::gateway::InboundGateway;
    use crate::channel::generated_inbound::{ChannelInboundEvent, ChannelProvider};
    use crate::channel::thread_identity::thread_prefix;
    assert_eq!(account.provider, ConnectorProvider::Wechat);
    let event = ChannelInboundEvent {
        schema_version: 1,
        event_id: "event-1".into(),
        provider: ChannelProvider::Wechat,
        account_id: account.account_id.clone(),
        peer: serde_json::json!({"type": "dm", "id": sender}),
        sender: serde_json::json!({"id": sender}),
        message: serde_json::json!({"type": "text", "text": "hi"}),
        reply_target: serde_json::json!({}),
        received_at: 1,
    };
    let identity = InboundGateway::default().admit(&event).expect("admitted");
    thread_prefix(
        ConnectorProvider::from(event.provider),
        &identity.opaque_subject,
    )
}

#[test]
fn a_rescan_keeps_the_same_conversation_for_the_same_sender() {
    let before = configured_account();
    let next = reauthorized_config(&config(), OLD_ID, OWNER, None).unwrap();
    let after = &next.accounts[0];
    // 路由输入不变：同一个人重扫后发来的消息还落在原来那条对话里。
    assert_eq!(after.provider, before.provider);
    assert_eq!(after.account_id, before.account_id);
    assert_eq!(thread_id_for(after, OWNER), thread_id_for(&before, OWNER));
    // 反证：若账号 id 跟着新 bot id 变了，对话就会另起一条。
    let drifted = ConnectorAccountConfig {
        account_id: NEW_BOT_ID.to_owned(),
        ..before.clone()
    };
    assert_ne!(
        thread_id_for(&drifted, OWNER),
        thread_id_for(&before, OWNER)
    );
}

#[test]
fn a_new_scanner_is_appended_without_dropping_existing_peers() {
    let next = reauthorized_config(&config(), OLD_ID, STRANGER, None).unwrap();
    let peers: Vec<&str> = next.accounts[0]
        .outbound_peer_allowlist
        .iter()
        .map(|peer| peer.peer_id.as_str())
        .collect();
    assert_eq!(peers, vec![OWNER, STRANGER]);
}

#[test]
fn the_model_is_only_filled_in_when_the_account_has_none() {
    let kept = reauthorized_config(&config(), OLD_ID, OWNER, Some("other".to_owned())).unwrap();
    assert_eq!(kept.accounts[0].model_key.as_deref(), Some("kimi"));
    let mut bare = config();
    bare.accounts[0].model_key = None;
    let filled = reauthorized_config(&bare, OLD_ID, OWNER, Some("picked".to_owned())).unwrap();
    assert_eq!(filled.accounts[0].model_key.as_deref(), Some("picked"));
}

#[test]
fn an_unknown_card_is_not_silently_created() {
    assert!(reauthorized_config(&config(), "ghost", OWNER, None).is_none());
}

#[test]
fn identity_comes_from_the_stored_scanner_first() {
    let account = configured_account();
    let stored = credential_json(&bot(OWNER)).unwrap();
    assert!(!identity_changed(Some(&stored), &account, OWNER));
    assert!(identity_changed(Some(&stored), &account, STRANGER));
}

#[test]
fn old_credentials_without_a_scanner_fall_back_to_the_peer_list() {
    let account = configured_account();
    let legacy = r#"{"bot_token":"t","base_url":"https://x"}"#;
    assert!(!identity_changed(Some(legacy), &account, OWNER));
    assert!(identity_changed(Some(legacy), &account, STRANGER));
    // 没有任何线索（名单为空、服务端也没给扫码人）时按同一个人处理，不拦用户。
    let mut empty = account.clone();
    empty.outbound_peer_allowlist.clear();
    assert!(!identity_changed(None, &empty, STRANGER));
    assert!(!identity_changed(None, &account, ""));
}

#[test]
fn the_stored_credential_still_reads_as_a_connector_credential() {
    let secret = credential_json(&bot(OWNER)).unwrap();
    assert_eq!(
        super::super::qr_login_core::bot_token(&secret).as_deref(),
        Some("fresh-token")
    );
    assert_eq!(
        secret_field(Some(&secret), SECRET_USER_ID).as_deref(),
        Some(OWNER)
    );
}

#[test]
fn replacing_overwrites_the_same_slot_and_leaves_no_orphan() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), PRINCIPAL);
    let keyring = ApiKeyStore::in_memory();
    let old = credential_json(&ConfirmedBot {
        bot_id: OLD_ID.to_owned(),
        ..bot(OWNER)
    })
    .unwrap();
    keyring
        .store_scoped_channel_secret(&scope, ConnectorProvider::Wechat.slug(), OLD_ID, &old)
        .unwrap();
    let fresh = credential_json(&bot(OWNER)).unwrap();

    commit_replacement(
        &keyring,
        &scope,
        &config(),
        OLD_ID,
        &fresh,
        Some(&old),
        || true,
    )
    .unwrap();

    assert_eq!(load(&keyring, &scope).as_deref(), Some(fresh.as_str()));
    assert!(keyring.has_raw_entry(&slot(&scope, OLD_ID)));
    // 新 bot id 不该另占一个槽位：那就是一张看不见的孤儿卡片。
    assert!(!keyring.has_raw_entry(&slot(&scope, NEW_BOT_ID)));
}

#[test]
fn a_failed_config_save_puts_the_previous_credential_back() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), PRINCIPAL);
    let keyring = ApiKeyStore::in_memory();
    let old = r#"{"bot_token":"stale","base_url":"https://x"}"#;
    keyring
        .store_scoped_channel_secret(&scope, ConnectorProvider::Wechat.slug(), OLD_ID, old)
        .unwrap();
    let fresh = credential_json(&bot(OWNER)).unwrap();

    let result = commit_replacement(
        &keyring,
        &scope,
        &config(),
        OLD_ID,
        &fresh,
        Some(old),
        || false,
    );

    assert_eq!(result, Err(CHANNEL_CONFIG_SAVE_FAILED));
    assert_eq!(load(&keyring, &scope).as_deref(), Some(old));
}

#[test]
fn a_failed_config_save_without_a_previous_credential_leaves_the_slot_empty() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), PRINCIPAL);
    let keyring = ApiKeyStore::in_memory();
    let fresh = credential_json(&bot(OWNER)).unwrap();

    let result = commit_replacement(&keyring, &scope, &config(), OLD_ID, &fresh, None, || false);

    assert_eq!(result, Err(CHANNEL_CONFIG_SAVE_FAILED));
    assert!(load(&keyring, &scope).is_none());
}

#[test]
fn a_failed_credential_write_never_touches_the_config() {
    let dir = tempfile::tempdir().unwrap();
    // 登记表只认稳定的 p2 主体；换一个不合规的主体就能让写 keyring 这一步失败。
    let broken = scope(dir.path(), "not-a-principal");
    let keyring = ApiKeyStore::in_memory();
    let saved = Cell::new(false);
    let fresh = credential_json(&bot(OWNER)).unwrap();

    let result = commit_replacement(&keyring, &broken, &config(), OLD_ID, &fresh, None, || {
        saved.set(true);
        true
    });

    assert_eq!(result, Err(CHANNEL_SECRET_SAVE_FAILED));
    assert!(
        !saved.get(),
        "config must stay as it was when the credential write fails"
    );
}
