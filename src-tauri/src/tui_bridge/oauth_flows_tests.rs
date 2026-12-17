use std::time::Duration;

use serde_json::{json, Map, Value};

use super::*;
use crate::host::oauth_flow::{flow_channel, FlowOutcome};
use crate::tui_bridge::connection::Connection;

const WAIT: Duration = Duration::from_secs(5);

fn started(flow_id: &str, done: FlowDone) -> FlowStarted {
    FlowStarted {
        flow_id: flow_id.to_owned(),
        url: "https://example.com/device".to_owned(),
        redirect_uri: Some("http://127.0.0.1:40500/callback".to_owned()),
        user_code: Some("ABCD-EFGH".to_owned()),
        expires_at_ms: 1_700_000_000_000,
        interval_secs: Some(5),
        browser_opened: false,
        manual_paste: true,
        done,
    }
}

fn target(key: &str, value: &str) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert(key.to_owned(), Value::from(value));
    map
}

async fn next_event(rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>) -> Value {
    let line = tokio::time::timeout(WAIT, rx.recv())
        .await
        .expect("completed event in time")
        .expect("channel open");
    serde_json::from_str(&line).expect("event json")
}

#[test]
fn loopback_views_use_authorization_url_and_never_carry_qr() {
    let (_notifier, done) = flow_channel();
    let (view, _done) = flow_view(Domain::Plugin, started("f-1", done), true);
    assert_eq!(view["authorization_url"], "https://example.com/device");
    assert!(view.get("verification_url").is_none());
    assert!(view.get("qr_modules").is_none());
    assert_eq!(view["redirect_uri"], "http://127.0.0.1:40500/callback");
    assert_eq!(view["expires_at"], 1_700_000_000_000_i64);
    assert_eq!(view["manual_paste"], true);
}

#[test]
fn device_views_carry_code_interval_and_qr_only_when_asked() {
    let (_notifier, done) = flow_channel();
    let (view, _done) = flow_view(Domain::Forge, started("f-2", done), false);
    assert_eq!(view["verification_url"], "https://example.com/device");
    assert_eq!(view["user_code"], "ABCD-EFGH");
    assert_eq!(view["interval"], 5);
    assert!(view.get("qr_modules").is_none());
    let (_notifier, done) = flow_channel();
    let (view, _done) = flow_view(Domain::Cli, started("f-3", done), true);
    let modules = view["qr_modules"].as_array().expect("qr modules");
    assert!(!modules.is_empty());
    assert!(modules
        .iter()
        .all(|row| row.as_array().map(Vec::len) == Some(modules.len())));
}

#[test]
fn completed_data_merges_target_and_failure_fields() {
    let ok = completed_data("f-ok", target("server_id", "srv"), Ok(()));
    assert_eq!(
        ok,
        json!({"flow_id": "f-ok", "server_id": "srv", "ok": true})
    );
    let failed = completed_data(
        "f-bad",
        target("host", "h"),
        Err("FORGE_OAUTH_DENIED".into()),
    );
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["host"], "h");
    assert_eq!(failed["error_code"], "FORGE_OAUTH_DENIED");
    assert_eq!(failed["message_key"], oauth_text::keys::DENIED);
}

#[tokio::test]
async fn completion_is_pushed_only_to_the_owner() {
    let (owner, mut owner_rx) = Connection::detached();
    let (other, _other_rx) = Connection::detached();
    let (notifier, done) = flow_channel();
    track(
        &owner,
        Domain::Plugin,
        "flow-own-1",
        target("plugin_id", "p"),
        done,
    );
    assert!(owned_by(&owner, Domain::Plugin, "flow-own-1"));
    assert!(!owned_by(&owner, Domain::Mcp, "flow-own-1"));
    assert!(!owned_by(&other, Domain::Plugin, "flow-own-1"));
    assert!(!take(&other, Domain::Plugin, "flow-own-1"));
    notifier.notify(Ok(()));
    let event = next_event(&mut owner_rx).await;
    assert_eq!(event["event"], events::PLUGIN_OAUTH_COMPLETED);
    assert_eq!(event["data"]["flow_id"], "flow-own-1");
    assert_eq!(event["data"]["plugin_id"], "p");
    assert_eq!(event["data"]["ok"], true);
    assert!(!owned_by(&owner, Domain::Plugin, "flow-own-1"));
}

#[tokio::test]
async fn a_dropped_notifier_reports_flow_not_found() {
    let (owner, mut rx) = Connection::detached();
    let (notifier, done) = flow_channel();
    track(
        &owner,
        Domain::Mcp,
        "flow-drop-1",
        target("server_id", "s"),
        done,
    );
    drop(notifier);
    let event = next_event(&mut rx).await;
    assert_eq!(event["event"], events::MCP_OAUTH_COMPLETED);
    assert_eq!(event["data"]["error_code"], codes::OAUTH_FLOW_NOT_FOUND);
}

#[tokio::test]
async fn taken_flows_are_not_pushed() {
    let (owner, mut rx) = Connection::detached();
    let (first, done) = flow_channel();
    track(
        &owner,
        Domain::Forge,
        "flow-take-1",
        target("host", "h"),
        done,
    );
    let (second, done) = flow_channel();
    track(
        &owner,
        Domain::Cli,
        "flow-take-2",
        target("entry_id", "e"),
        done,
    );
    assert!(take(&owner, Domain::Forge, "flow-take-1"));
    let rest = take_all(&owner);
    assert_eq!(rest, vec![("flow-take-2".to_owned(), Domain::Cli)]);
    let outcome: FlowOutcome = Ok(());
    first.notify(outcome.clone());
    second.notify(outcome);
    let quiet = tokio::time::timeout(Duration::from_millis(300), rx.recv()).await;
    assert!(quiet.is_err(), "摘掉的 flow 不再推送");
}
