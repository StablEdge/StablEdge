use serde_json::json;

use super::*;

#[test]
fn only_system_and_supported_tags_are_accepted() {
    assert!(is_valid_locale(LOCALE_SYSTEM));
    assert!(is_valid_locale("zh-CN"));
    assert!(is_valid_locale("en-US"));
    for bad in ["", "en", "EN-us", "xx-YY", "zh-CN "] {
        assert!(!is_valid_locale(bad), "{bad:?}");
    }
}

#[test]
fn every_supported_tag_is_accepted() {
    for tag in stabledge_tui_client::i18n::supported_locales() {
        assert!(is_valid_locale(tag), "{tag}");
    }
}

#[test]
fn gui_host_answers_unsupported_with_its_own_key() {
    // 单测进程没标纯终端宿主，按图形版走。
    assert!(!crate::host::role::is_terminal_host());
    let error = set(&json!({ "locale": "en-US" })).unwrap_err();
    assert_eq!(error.code, codes::UNSUPPORTED);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::LOCALE_SET_UNSUPPORTED)
    );
}
