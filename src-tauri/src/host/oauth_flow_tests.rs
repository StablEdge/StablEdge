use super::*;

#[test]
fn flow_id_is_sha256_prefix_hex_and_does_not_contain_the_state() {
    let state = "q2sV1a-very-secret-state";
    let id = flow_id_for_state(state);
    assert_eq!(id.len(), FLOW_ID_BYTES * 2);
    assert!(id
        .chars()
        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    assert!(!id.contains(state));
    assert_eq!(id, flow_id_for_state(state));
    assert_ne!(id, flow_id_for_state("another-state"));
    // sha256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    assert_eq!(flow_id_for_state("abc"), "ba7816bf8f01cfea414140de5dae2223");
}

#[test]
fn random_flow_ids_differ() {
    assert_ne!(random_flow_id(), random_flow_id());
}

#[test]
fn open_browser_param_defaults_to_auto_and_rejects_unknown_values() {
    assert_eq!(BrowserMode::from_param(None), Some(BrowserMode::Auto));
    assert_eq!(
        BrowserMode::from_param(Some("auto")),
        Some(BrowserMode::Auto)
    );
    assert_eq!(
        BrowserMode::from_param(Some("never")),
        Some(BrowserMode::Never)
    );
    assert_eq!(BrowserMode::from_param(Some("always")), None);
    assert!(!BrowserMode::Never.open_for_terminal("https://example.com/authorize"));
}

#[test]
fn expiry_is_in_unix_milliseconds() {
    let before = now_ms();
    let at = expires_at_ms(Duration::from_secs(300));
    assert!(at >= before + 300_000 && at <= now_ms() + 300_000);
    // 2020-01-01 之后、毫秒量级。
    assert!(before > 1_577_836_800_000);
}

#[tokio::test]
async fn notifier_delivers_once_and_a_dropped_notifier_closes_the_channel() {
    let (notifier, done) = flow_channel();
    notifier.notify(Err(FlowFailure::new("PLUGIN_OAUTH_STATE_EXPIRED")));
    assert_eq!(
        done.await.expect("outcome"),
        Err(FlowFailure::new("PLUGIN_OAUTH_STATE_EXPIRED"))
    );
    let (notifier, done) = flow_channel();
    drop(notifier);
    assert!(done.await.is_err());
}
