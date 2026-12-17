use super::*;
use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
use crate::channel::generated_outbound::{
    ChannelOperation, ChannelOutboundRequest, ChannelProvider,
};
use crate::state::{AccountScope, AccountScopeSnapshot};
use tempfile::tempdir;

fn service(user_root: &std::path::Path) -> ChannelService {
    let account_scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: "user".into(),
        user_hash: "hash".into(),
        user_root: user_root.to_path_buf(),
        ..Default::default()
    }));
    ChannelService::new(user_root.to_path_buf(), account_scope, true)
}

fn request() -> ChannelOutboundRequest {
    ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: "delivery".into(),
        request_id: "request".into(),
        provider: ChannelProvider::Webhook,
        account_id: "account".into(),
        peer: serde_json::json!({"id": "peer"}),
        operation: ChannelOperation::Send,
        message: serde_json::json!({"text": "hello"}),
        attachment_refs: Vec::new(),
        reply_target: serde_json::json!({}),
    }
}

fn config() -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Webhook,
            account_id: "account".into(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: vec!["peer".into()],
            model_key: None,
            proxy_url: None,
        }],
    }
}

#[tokio::test]
async fn account_teardown_clears_the_outbox_ledger() {
    let dir = tempdir().expect("tempdir");
    let service = service(dir.path());
    let config = config();
    let request = request();

    service
        .reserve_outbound(&config, &request)
        .await
        .expect("first reservation");
    assert!(service.reserve_outbound(&config, &request).await.is_err());

    service.teardown_account_scope().await;

    service
        .reserve_outbound(&config, &request)
        .await
        .expect("new account gets a fresh ledger");
}

#[tokio::test]
async fn a_reserved_delivery_is_tracked_for_the_notice_ledger() {
    // ack 帧只带 delivery_id：reserve 时不记下对面是谁，白名单失败就无从提示。
    let dir = tempdir().expect("tempdir");
    let service = service(dir.path());
    let request = request();
    service
        .reserve_outbound(&config(), &request)
        .await
        .expect("reserved");
    let notice = service.notices.lock().await.on_ack(
        &request.delivery_id,
        Some("CHANNEL_REPLY_WINDOW_EXPIRED"),
        0,
    );
    assert_eq!(notice.map(|item| item.provider), Some("webhook".to_owned()));
}

#[tokio::test]
async fn a_dingtalk_dm_is_still_reachable_after_a_restart() {
    let dir = tempdir().expect("tempdir");
    let peer = serde_json::json!({"type": "dm", "id": "cid-1"});
    service(dir.path())
        .remember_route(
            "channel-dingtalk-abc",
            PeerRoute {
                provider: ChannelProvider::Dingtalk,
                account_id: "client".into(),
                peer: peer.clone(),
                reply_target: serde_json::json!({"message_id": "m", "staff_id": "staff-1"}),
            },
        )
        .await;
    // 新进程的内存路由是空的；钉钉单聊靠落盘的员工 ID 仍然发得出去。
    let route = service(dir.path())
        .latest_peer_route(ChannelProvider::Dingtalk, "client", "cid-1")
        .await
        .expect("route after restart");
    assert_eq!(route.peer, peer);
    assert_eq!(
        route.reply_target,
        serde_json::json!({"staff_id": "staff-1"})
    );
}

#[tokio::test]
async fn a_wechat_peer_still_needs_a_fresh_message_after_a_restart() {
    let dir = tempdir().expect("tempdir");
    service(dir.path())
        .remember_route(
            "channel-wechat-abc",
            PeerRoute {
                provider: ChannelProvider::Wechat,
                account_id: "bot".into(),
                peer: serde_json::json!({"type": "dm", "id": "u-1"}),
                reply_target: serde_json::json!({"context_token": "t"}),
            },
        )
        .await;
    assert!(service(dir.path())
        .latest_peer_route(ChannelProvider::Wechat, "bot", "u-1")
        .await
        .is_none());
}
