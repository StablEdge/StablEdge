use serde_json::json;

use super::*;

fn device_spec() -> LoginSpec {
    LoginSpec::DeviceCode {
        start: vec!["auth".into()],
        poll: vec!["poll".into()],
        verification_url_pointer: "/url".into(),
        device_code_pointer: "/code".into(),
        setup: None,
    }
}

#[test]
fn only_logged_out_entries_carry_a_login_kind() {
    let terminal = LoginSpec::Terminal {
        argv: vec!["auth".into(), "login".into()],
    };
    assert_eq!(
        login_kind(&device_spec(), CliAuthState::LoggedOut),
        Some("device")
    );
    assert_eq!(
        login_kind(&terminal, CliAuthState::NeedsRelogin),
        Some("terminal")
    );
    assert_eq!(
        login_kind(&terminal, CliAuthState::Unknown),
        Some("terminal")
    );
    for state in [
        CliAuthState::LoggedIn,
        CliAuthState::LoggingIn,
        CliAuthState::NotInstalled,
        CliAuthState::UnsupportedVersion,
    ] {
        assert_eq!(login_kind(&device_spec(), state), None, "{state:?}");
    }
}

#[test]
fn oauth_declarations_are_read_from_the_plugin_manifest() {
    let records = json!([
        {"plugin_id": "a", "manifest": {"credentials": [{"kind": "static"}, {"kind": "oauth2"}]}},
        {"plugin_id": "b", "manifest": {"credentials": [{"kind": "static"}]}},
        {"plugin_id": "c", "manifest": {}},
    ]);
    assert!(declares_oauth(&records, "a"));
    assert!(!declares_oauth(&records, "b"));
    assert!(!declares_oauth(&records, "c"));
    assert!(!declares_oauth(&records, "missing"));
}

#[test]
fn oauth_marks_are_both_fields() {
    let mut item = json!({"id": "srv", "available": true});
    set_oauth(&mut item, false);
    assert_eq!(item["needs_oauth"], true);
    assert_eq!(item["oauth_authorized"], false);
}

#[test]
fn registered_catalog_ids_win_and_unknown_tools_need_no_login() {
    assert_eq!(
        catalog_id_of("whatever", Some("cat-x")).as_deref(),
        Some("cat-x")
    );
    assert_eq!(catalog_id_of("definitely-not-a-catalog-bin", None), None);
    assert_eq!(
        catalog_id_of("definitely-not-a-catalog-bin", Some("")),
        None
    );
    if let Some(entry) = crate::cli::catalog::cli_entries().next() {
        assert_eq!(catalog_id_of(&entry.bin, None), Some(entry.id.clone()));
    }
}
