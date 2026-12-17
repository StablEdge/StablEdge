use serde_json::json;

use super::*;
use crate::channel::commands_core::NewAccount;
use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
use crate::channel::generated_status::ConnectorLifecycleState;

fn account(id: &str, model: Option<&str>) -> ConnectorAccountConfig {
    NewAccount {
        provider: ConnectorProvider::Telegram,
        account_id: id.into(),
        model_key: model.map(str::to_owned),
        permission: RemotePermission::default(),
    }
    .into_config()
}

fn status(state: ConnectorLifecycleState) -> ConnectorStatus {
    ConnectorStatus {
        schema_version: 1,
        state,
        attempt: 0,
        pid: None,
        error_code: None,
        retryable: false,
        updated_at: 0,
    }
}

#[test]
fn clearable_distinguishes_absent_null_and_text() {
    assert_eq!(clearable(&json!({}), "model_key").unwrap(), None);
    assert_eq!(
        clearable(&json!({ "model_key": null }), "model_key").unwrap(),
        Some(None)
    );
    assert_eq!(
        clearable(&json!({ "model_key": "  " }), "model_key").unwrap(),
        Some(None)
    );
    assert_eq!(
        clearable(&json!({ "model_key": " m1 " }), "model_key").unwrap(),
        Some(Some("m1".to_owned()))
    );
    assert!(clearable(&json!({ "model_key": 3 }), "model_key").is_err());
}

#[test]
fn patch_only_touches_given_fields() {
    let patch =
        patch_of(&json!({ "allow_send_files": true, "permission": "workspace-write" })).unwrap();
    let mut target = account("a", Some("m1"));
    patch.apply(&mut target);
    assert!(target.allow_send_files);
    assert_eq!(target.permission, RemotePermission::WorkspaceWrite);
    assert_eq!(target.model_key.as_deref(), Some("m1"));
    let cleared = patch_of(&json!({ "model_key": null, "peer_approval": "manual" })).unwrap();
    cleared.apply(&mut target);
    assert_eq!(target.model_key, None);
    assert_eq!(target.peer_approval, PeerApproval::Manual);
    assert!(patch_of(&json!({ "permission": "root" })).is_err());
    assert!(patch_of(&json!({ "allow_send_files": "yes" })).is_err());
}

#[test]
fn raising_to_full_needs_confirm_once() {
    let full = patch_of(&json!({ "permission": "full" })).unwrap();
    assert!(needs_full_confirm(RemotePermission::ReadOnly, &full));
    assert!(!needs_full_confirm(RemotePermission::Full, &full));
    let lower = patch_of(&json!({ "permission": "read-only" })).unwrap();
    assert!(!needs_full_confirm(RemotePermission::Full, &lower));
    assert!(!needs_full_confirm(
        RemotePermission::ReadOnly,
        &AccountPatch::default()
    ));
}

#[test]
fn diagnostics_match_the_gui_shape_without_secrets() {
    let mut with_peer = account("bot", Some("m1"));
    with_peer.outbound_peer_allowlist = vec!["peer-secret-id".into()];
    let config = ChannelConfig {
        enabled: true,
        accounts: vec![with_peer, account("idle", None)],
    };
    let report = diagnostics_of(&status(ConnectorLifecycleState::Healthy), &config);
    assert_eq!(report["enabled"], true);
    assert_eq!(report["accounts"][0]["accountId"], "bot");
    assert_eq!(report["accounts"][0]["modelSet"], true);
    assert_eq!(report["accounts"][0]["sessions"], 1);
    assert_eq!(report["accounts"][1]["modelSet"], false);
    assert_eq!(report["accounts"][0]["permission"], "read-only");
    assert!(report["status"]["state"].is_string());
    assert!(!report.to_string().contains("peer-secret-id"));
}

#[test]
fn running_states_match_the_gui() {
    for state in [
        ConnectorLifecycleState::Starting,
        ConnectorLifecycleState::Healthy,
        ConnectorLifecycleState::Degraded,
        ConnectorLifecycleState::Backoff,
    ] {
        assert!(core::connector_running(&status(state)));
    }
    for state in [
        ConnectorLifecycleState::Disabled,
        ConnectorLifecycleState::Stopped,
        ConnectorLifecycleState::Failed,
    ] {
        assert!(!core::connector_running(&status(state)));
    }
}
