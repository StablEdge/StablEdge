//! `APP_IDENTIFIER` 与 tauri 配置的一致性。

use super::constants::APP_IDENTIFIER;
#[cfg(feature = "gui")]
use super::gui::identifier_matches;

/// 当前形态的 tauri 配置：团队版读 `tauri.conf.json`，Me 读覆盖它 identifier 的
/// `tauri.me.conf.json`（internal 分支改读 `tauri.internal.conf.json`）。
#[cfg(not(feature = "me"))]
const TAURI_CONF: &str = include_str!("../../tauri.conf.json");
#[cfg(feature = "me")]
const TAURI_CONF: &str = include_str!("../../tauri.me.conf.json");
/// tauri 配置里应用标识的字段名。
const IDENTIFIER_FIELD: &str = "identifier";

#[test]
fn app_identifier_equals_tauri_conf_identifier_field() {
    let conf: serde_json::Value =
        serde_json::from_str(TAURI_CONF).expect("tauri.conf.json must be valid JSON");
    let identifier = conf
        .get(IDENTIFIER_FIELD)
        .and_then(serde_json::Value::as_str)
        .expect("tauri.conf.json must have a string `identifier` field");
    assert_eq!(identifier, APP_IDENTIFIER);
}

#[cfg(feature = "gui")]
#[test]
fn identifier_matches_only_the_exact_app_identifier() {
    assert!(identifier_matches(APP_IDENTIFIER));
    assert!(!identifier_matches(&format!("{APP_IDENTIFIER}.internal")));
    assert!(!identifier_matches(""));
}
