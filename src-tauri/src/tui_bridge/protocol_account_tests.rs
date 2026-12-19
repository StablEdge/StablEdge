use std::collections::HashSet;

use serde_json::Value;

use super::*;

const ZH_CN: &str = include_str!("../../../src/i18n/locales/zh-CN/tui.json");
const EN_US: &str = include_str!("../../../src/i18n/locales/en-US/tui.json");
const NAMESPACE_PREFIX: &str = "tui:";

const ALL_CODES: [&str; 10] = [
    codes::PASSWORD_CHANGE_REQUIRED,
    codes::PASSWORD_OLD_WRONG,
    codes::PASSWORD_FIELDS_REQUIRED,
    codes::PASSWORD_STILL_REQUIRED,
    codes::PASSWORD_CHANGE_FAILED,
    codes::NO_PASSWORD_CHANGE_PENDING,
    codes::SECRET_QUESTION_NOT_FOUND,
    codes::SECRET_FIELDS_INVALID,
    codes::SECRET_SCOPE_CHANGED,
    codes::SECRET_ANSWER_REJECTED,
];

const ALL_KEYS: [&str; 16] = [
    keys::PASSWORD_CHANGE_REQUIRED,
    keys::PASSWORD_OLD_WRONG,
    keys::PASSWORD_FIELDS_REQUIRED,
    keys::PASSWORD_STILL_REQUIRED,
    keys::PASSWORD_FAILED,
    keys::PASSWORD_NETWORK,
    keys::PASSWORD_NO_PENDING,
    keys::SECRET_NOT_FOUND,
    keys::SECRET_FIELDS_INVALID,
    keys::SECRET_SCOPE_CHANGED,
    keys::SECRET_ANSWER_REJECTED,
    keys::SECRET_STORE_FAILED,
    keys::FORGE_FAILED,
    keys::BAD_CURSOR,
    keys::LOCALE_SET_UNSUPPORTED,
    keys::KEYRING_UNLOCK_UNSUPPORTED,
];

#[test]
fn codes_are_bridge_codes_and_distinct() {
    let unique: HashSet<_> = ALL_CODES.iter().collect();
    assert_eq!(unique.len(), ALL_CODES.len());
    for code in ALL_CODES {
        assert!(code.starts_with("TUI_BRIDGE_"), "{code}");
    }
}

#[test]
fn every_key_is_written_in_both_hand_written_bundles() {
    assert_in_bundles(&ALL_KEYS);
}

/// 只在 Linux 上有的键（在终端里解钥匙串）。
#[cfg(target_os = "linux")]
#[test]
fn linux_only_keys_are_written_too() {
    assert_in_bundles(&[keys::KEYRING_UNLOCK_WRONG, keys::KEYRING_UNLOCK_FAILED]);
}

fn assert_in_bundles(keys: &[&str]) {
    for raw in [ZH_CN, EN_US] {
        let bundle: Value = serde_json::from_str(raw).unwrap();
        for &key in keys {
            let flat = key.strip_prefix(NAMESPACE_PREFIX).unwrap();
            let text = bundle.get(flat).and_then(Value::as_str);
            assert!(text.is_some_and(|t| !t.is_empty()), "{key}");
        }
    }
}

#[test]
fn capability_literals_never_change() {
    assert_eq!(capabilities::AUTH_CHANGE_PASSWORD, "auth.change_password");
    assert_eq!(capabilities::QUESTION_SECRET_INPUT, "question.secret_input");
    assert_eq!(capabilities::FORGE_TOKEN, "forge.token");
    assert_eq!(
        capabilities::THREADS_MESSAGES_BEFORE,
        "threads.messages.before"
    );
    assert_eq!(capabilities::UI_LOCALE_SET, "ui_locale.set");
    assert_eq!(capabilities::AUTH_KEYRING_UNLOCK, "auth.keyring_unlock");
}

#[test]
fn methods_are_distinct() {
    let all = [
        methods::AUTH_CHANGE_PASSWORD,
        methods::QUESTION_SECRET_SUBMIT,
        methods::FORGE_TOKEN_URL,
        methods::FORGE_ACCOUNT_ADD,
        methods::UI_LOCALE_SET,
        methods::AUTH_KEYRING_UNLOCK,
    ];
    let unique: HashSet<_> = all.iter().collect();
    assert_eq!(unique.len(), all.len());
}

#[test]
fn secret_card_threshold_is_a_valid_version() {
    assert!(super::super::version::parse(CLIENT_PROTOCOL_SECRET_CARDS).is_some());
}
