use super::*;
use crate::channel::config::ConnectorAccountConfig;
use crate::channel::generated_backfill_result::ChannelBackfillStatus;
use crate::channel::lifecycle::CHANNEL_CONNECTOR_UNAVAILABLE;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::sync::Arc;

fn config(allowed: &[&str]) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: "cli_app".into(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: allowed.iter().map(|peer| (*peer).into()).collect(),
            model_key: None,
            proxy_url: None,
        }],
    }
}

fn backfill_request(peer: &str) -> ChannelBackfillRequest {
    ChannelBackfillRequest {
        schema_version: 1,
        request_id: "intake-bf:1".into(),
        account_id: "cli_app".into(),
        peer_id: peer.into(),
        since_ms: 0,
        max_pages: 1,
        peer_type: None,
    }
}

fn result(request_id: &str) -> ChannelBackfillResult {
    ChannelBackfillResult {
        schema_version: 1,
        request_id: request_id.into(),
        account_id: "cli_app".into(),
        peer_id: "oc_team".into(),
        status: ChannelBackfillStatus::Completed,
        fetched_count: 0,
        max_create_time_ms: None,
        error_code: None,
        truncated: None,
        retryable: false,
        completed_at: 1,
    }
}

#[test]
fn backfill_only_reads_admitted_peers_of_enabled_accounts() {
    let lark = ConnectorProvider::Lark;
    let ok = backfill_request("oc_team");
    assert_eq!(authorize(&config(&["oc_team"]), lark, &ok), Ok(()));
    assert_eq!(
        authorize(&config(&[]), lark, &ok),
        Err(CHANNEL_INBOUND_DENIED),
        "撤销放行的群不再读历史"
    );
    let disabled = ChannelConfig {
        enabled: false,
        ..config(&["oc_team"])
    };
    assert_eq!(authorize(&disabled, lark, &ok), Err(CHANNEL_DISABLED));
    assert_eq!(
        authorize(&config(&["oc_team"]), ConnectorProvider::Slack, &ok),
        Err(CHANNEL_ACCOUNT_DISABLED)
    );
    let invalid = ChannelBackfillRequest { max_pages: 0, ..ok };
    assert_eq!(
        authorize(&config(&["oc_team"]), lark, &invalid),
        Err(CHANNEL_BACKFILL_REQUEST_INVALID)
    );
}

#[tokio::test]
async fn results_reach_only_their_own_waiter() {
    let mut waiters = BackfillWaiters::default();
    let mine = waiters.watch("bf-1");
    let other = waiters.watch("bf-2");
    assert!(!waiters.resolve(result("bf-unknown")));
    assert!(waiters.resolve(result("bf-2")));
    assert!(waiters.resolve(result("bf-1")));
    assert_eq!(mine.await.unwrap().request_id, "bf-1");
    assert_eq!(other.await.unwrap().request_id, "bf-2");
}

#[tokio::test]
async fn a_stopped_connector_fails_the_request_and_drops_the_waiter() {
    let dir = tempfile::tempdir().unwrap();
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        user_root: dir.path().to_path_buf(),
        ..Default::default()
    }));
    let channel = ChannelService::new(dir.path().to_path_buf(), scope, true);
    let outcome = request(
        &channel,
        &config(&["oc_team"]),
        ConnectorProvider::Lark,
        &backfill_request("oc_team"),
        Duration::from_millis(10),
    )
    .await;
    assert_eq!(outcome, Err(CHANNEL_CONNECTOR_UNAVAILABLE));
    assert!(!channel.resolve_backfill(result("intake-bf:1")).await);
}
