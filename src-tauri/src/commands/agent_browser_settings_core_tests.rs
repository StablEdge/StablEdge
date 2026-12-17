use std::collections::BTreeSet;

use super::*;

#[test]
fn login_modes_parse_like_the_stored_values() {
    assert_eq!(parse_login_mode("auto"), Some(LoginMode::Auto));
    assert_eq!(parse_login_mode(" Ask "), Some(LoginMode::Ask));
    assert_eq!(parse_login_mode("off"), Some(LoginMode::Off));
    assert_eq!(parse_login_mode("always"), None);
    assert_eq!(parse_login_mode(""), None);
}

#[test]
fn snapshots_never_carry_a_local_path() {
    let snapshot = AgentBrowserSnapshot {
        login_mode: LoginMode::Ask,
        remembered_sites: 2,
        backend: BackendKind::EdgeCdp,
        active_sessions: 1,
    };
    let wire = serde_json::to_value(snapshot).unwrap();
    let keys: BTreeSet<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    let expected: BTreeSet<&str> = [
        "login_mode",
        "remembered_sites",
        "backend",
        "active_sessions",
    ]
    .into();
    assert_eq!(keys, expected);
    assert_eq!(wire["login_mode"], "ask");
}

#[test]
fn settings_changed_fields_name_snapshot_fields() {
    let snapshot = AgentBrowserSnapshot {
        login_mode: LoginMode::Auto,
        remembered_sites: 0,
        backend: BackendKind::EdgeCdp,
        active_sessions: 0,
    };
    let wire = serde_json::to_value(snapshot).unwrap();
    assert!(wire.get(changed_fields::LOGIN_MODE).is_some());
    assert!(wire.get(changed_fields::REMEMBERED_SITES).is_some());
    assert_eq!(sections::BROWSER, "browser");
}
