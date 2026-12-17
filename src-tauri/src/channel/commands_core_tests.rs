use super::*;

const ACCOUNT_ID: &str = "bot-1";
const MODEL_KEY: &str = "model-a";

fn new_account(permission: RemotePermission) -> NewAccount {
    NewAccount {
        provider: ConnectorProvider::ALL[0],
        account_id: ACCOUNT_ID.to_owned(),
        model_key: Some(MODEL_KEY.to_owned()),
        permission,
    }
}

#[test]
fn a_new_account_starts_enabled_with_an_empty_allowlist() {
    let config = new_account(RemotePermission::ReadOnly).into_config();
    assert!(config.enabled);
    assert!(!config.allow_send_files);
    assert!(config.outbound_peer_allowlist.is_empty());
    assert!(config.proxy_url.is_none());
    assert_eq!(config.account_id, ACCOUNT_ID);
    assert_eq!(config.model_key.as_deref(), Some(MODEL_KEY));
}

#[test]
fn the_chosen_permission_is_kept() {
    let config = new_account(RemotePermission::WorkspaceWrite).into_config();
    assert_eq!(config.permission, RemotePermission::WorkspaceWrite);
}
