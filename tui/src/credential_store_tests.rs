//! `credential_store` 的单测：老宿主、系统钥匙串、存文件、没存下各怎么取、怎么说。

use super::*;
use serde_json::json;

const DIR: &str = "/home/u/.config/StablEdge/credentials";

#[test]
fn old_host_and_system_mean_keychain() {
    for auth in [
        json!({"logged_in": false}),
        json!({"logged_in": true, "credential_store": {"kind": "system"}}),
        json!({"credential_store": {"kind": "something-new"}}),
    ] {
        let store = CredentialStore::parse(&auth);
        assert_eq!(store, CredentialStore::System);
        assert!(store.notice().is_none());
        assert!(store.unsaved_warning().is_none());
    }
}

#[test]
fn file_store_names_the_directory() {
    let store = CredentialStore::parse(&json!({
        "logged_in": false,
        "credential_store": {"kind": "file", "path": DIR}
    }));
    assert_eq!(store.file_path(), Some(DIR));
    assert!(store.notice().unwrap().contains(DIR));
    assert!(store.unsaved_warning().is_none());
}

/// 还没连上宿主时按编译期形态：Me 说模型 Key，团队版说登录凭据。
#[test]
fn file_notice_follows_account_login() {
    let store = CredentialStore::parse(&json!({
        "credential_store": {"kind": "file", "path": DIR, "session_saved": false}
    }));
    let expected = if cfg!(feature = "me") {
        t!(NOTICE_MODEL_KEYS, path = DIR)
    } else {
        t!(NOTICE_LOGIN, path = DIR)
    };
    assert_eq!(store.notice().unwrap(), expected);
    assert_eq!(store.unsaved_warning().is_some(), !cfg!(feature = "me"));
}

#[cfg(not(feature = "me"))]
#[test]
fn keyring_unlock_offer_is_read_and_can_be_dropped() {
    let parse = |offer: Value| {
        CredentialStore::parse(&json!({
            "logged_in": false,
            "credential_store": {"kind": "file", "path": DIR, "keyring_unlock": offer}
        }))
    };
    assert_eq!(parse(json!("terminal")).unlock(), Some(Unlock::Terminal));
    assert_eq!(
        parse(json!("unsupported")).unlock(),
        Some(Unlock::Unsupported)
    );
    assert_eq!(parse(json!("something-new")).unlock(), None);
    assert_eq!(parse(Value::Null).unlock(), None);
    let mut store = parse(json!("terminal"));
    store.forget_unlock();
    assert_eq!(store.unlock(), None);
    assert_eq!(store.file_path(), Some(DIR));
    assert_eq!(CredentialStore::System.unlock(), None);
}

#[test]
fn unsaved_session_is_spelled_out() {
    let store = CredentialStore::parse(&json!({
        "logged_in": true,
        "credential_store": {"kind": "file", "path": DIR, "session_saved": false, "save_error": "no_space"}
    }));
    // Me 没有账号登录，凭据文件没存上也不说（unsaved_warning 先看 flavor::account_login）。
    if !crate::flavor::account_login() {
        assert_eq!(store.unsaved_warning(), None);
        return;
    }
    let warning = store.unsaved_warning().unwrap();
    assert!(warning.contains(&t!("tui:credential.saveError.noSpace")));
}

#[cfg(not(feature = "me"))]
#[test]
fn unknown_or_missing_reason_falls_back_to_write_failed() {
    let fallback = t!("tui:credential.saveError.writeFailed");
    for extra in [json!("disk-on-fire"), Value::Null] {
        let mut store = json!({"kind": "file", "path": DIR, "session_saved": false});
        if !extra.is_null() {
            store["save_error"] = extra;
        }
        let parsed = CredentialStore::parse(&json!({ "credential_store": store }));
        assert!(parsed.unsaved_warning().unwrap().contains(&fallback));
    }
}
