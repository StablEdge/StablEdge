use super::*;

const KNOWN_BOT: &str = "known@im.bot";
const FRESH_BOT: &str = "fresh@im.bot";
const SCANNER: &str = "owner@im.user";

fn qr_account(account_id: &str) -> ConnectorAccountConfig {
    ConnectorAccountConfig {
        provider: QR_PROVIDER,
        account_id: account_id.to_owned(),
        enabled: true,
        permission: RemotePermission::default(),
        allow_send_files: false,
        peer_approval: Default::default(),
        outbound_peer_allowlist: Vec::new(),
        model_key: None,
        proxy_url: None,
    }
}

fn confirmed(user_id: &str) -> ConfirmedBot {
    ConfirmedBot {
        bot_id: FRESH_BOT.to_owned(),
        bot_token: "tok".to_owned(),
        base_url: "https://idc.example".to_owned(),
        user_id: user_id.to_owned(),
    }
}

#[test]
fn the_qr_provider_is_the_one_that_supports_qr_login() {
    assert!(QR_PROVIDER.supports_qr_login());
}

#[test]
fn the_stored_credential_keeps_the_login_endpoint_next_to_the_token() {
    // 登录时服务端会指定就近接入点；只存 token 的话连接器只能猜一个域名，
    // 表现为"扫码成功但一条消息都收不到"。
    let secret =
        serde_json::json!({"bot_token": "tok", "base_url": "https://idc.example"}).to_string();
    assert_eq!(bot_token(&secret).as_deref(), Some("tok"));
}

#[test]
fn a_credential_that_is_not_ours_yields_no_token() {
    // 旧版本或别的 provider 的裸串不该被当成扫码凭据用。
    assert!(bot_token("plain-token").is_none());
    assert!(bot_token(r#"{"bot_token": ""}"#).is_none());
}

#[test]
fn the_add_entry_creates_a_card_unless_the_bot_is_already_configured() {
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![qr_account(KNOWN_BOT)],
    };
    // 新 bot id：走新建，「添加」入口照常多一张卡片。
    assert!(!is_configured_account(&config, FRESH_BOT));
    // 已有的 bot id：走原位替换，不能出现两张同 id 的卡片。
    assert!(is_configured_account(&config, KNOWN_BOT));
    // 只认扫码渠道的卡片：别的渠道恰好同名不算。
    let mut other = config.clone();
    other.accounts[0].provider = ConnectorProvider::ALL
        .into_iter()
        .find(|provider| !provider.supports_qr_login())
        .unwrap();
    assert!(!is_configured_account(&other, KNOWN_BOT));
}

#[test]
fn a_scanned_account_admits_the_scanner_and_keeps_files_off() {
    let account = scanned_account(&confirmed(SCANNER), RemotePermission::Full, "m".to_owned());
    assert_eq!(account.provider, QR_PROVIDER);
    assert_eq!(account.account_id, FRESH_BOT);
    assert!(!account.allow_send_files);
    assert_eq!(account.permission, RemotePermission::Full);
    assert_eq!(account.outbound_peer_allowlist.len(), 1);
    assert!(account.outbound_peer_allowlist[0].is_auto_scanned());
}

#[test]
fn a_scan_without_a_scanner_id_leaves_the_allowlist_empty() {
    let account = scanned_account(&confirmed(""), RemotePermission::ReadOnly, "m".to_owned());
    assert!(account.outbound_peer_allowlist.is_empty());
}
