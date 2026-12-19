use serde_json::json;

use super::*;
use crate::protocol::{account, browser, connect, manage, methods, projects, sync};

#[test]
fn literals_match_protocol_constants() {
    let constants = [
        methods::HELLO,
        methods::AUTH_LOGIN,
        account::methods::AUTH_CHANGE_PASSWORD,
        account::methods::AUTH_KEYRING_UNLOCK,
        connect::methods::CHANNEL_ACCOUNT_CREATE,
        account::methods::FORGE_ACCOUNT_ADD,
        sync::ISSUE_SYNC_CREDENTIALS_SAVE,
        manage::methods::MCP_SECRET_SET,
        methods::PLUGIN_OAUTH_CLIENT_SECRET_SET,
        methods::PLUGIN_OAUTH_COMPLETE_MANUAL,
        methods::MCP_OAUTH_COMPLETE_MANUAL,
        account::methods::QUESTION_SECRET_SUBMIT,
        browser::methods::CREDENTIALS_UPSERT,
        projects::methods::REMOTE_HOSTS_UPSERT,
        projects::methods::REMOTE_HOSTS_TEST,
        projects::methods::REMOTE_HOSTS_TRUST,
        connect::control::ACCOUNT_SET_SECRET,
        connect::control::ACCOUNT_UPDATE,
    ];
    for constant in constants {
        assert!(is_sensitive(constant), "{constant} 不在敏感方法表里");
    }
    assert!(!is_sensitive(methods::THREADS_LIST));
}

#[test]
fn scrub_clears_nested_strings() {
    let mut value = json!({"secret": "s", "list": ["a", {"b": "c"}, 1, false, null]});
    scrub(&mut value);
    assert_eq!(
        value,
        json!({"secret": "", "list": ["", {"b": ""}, 1, false, null]})
    );
}
