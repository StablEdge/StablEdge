//! `forge.*`（支10b）分派的定向测试：路由认领、能力串字面值、分派前校验（不碰宿主状态）。

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;

#[test]
fn claims_its_methods_exactly() {
    for method in methods::ALL {
        assert!(handles(method), "{method}");
    }
    // 账号入口与设备码登录仍归原来的族，本族不抢。
    for other in ["forge.account.add", "forge.token.url", "forge.oauth.start"] {
        assert!(!handles(other), "{other}");
    }
    assert!(super::super::account_dispatch::handles("forge.account.add"));
    assert!(super::super::account_dispatch::handles("forge.token.url"));
    assert!(super::super::oauth::handles("forge.oauth.start"));
    assert!(!super::super::account_dispatch::handles(
        methods::ACCOUNT_LIST
    ));
    assert!(!super::super::oauth::handles(methods::ACCOUNT_REMOVE));
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/forge.rs` 的常量逐字照抄。
    assert_eq!(
        capabilities(),
        ["forge.accounts", "forge.platform", "forge.onboard"]
    );
    let all = crate::tui_bridge::host_caps::host_capabilities();
    for cap in capabilities() {
        assert!(all.contains(&cap), "{cap}");
    }
}

#[test]
fn account_remove_requires_confirm() {
    let err = precheck(
        methods::ACCOUNT_REMOVE,
        &json!({"key": "github/github.com/a"}),
    )
    .unwrap_err();
    assert_eq!(err.code, MANAGE_CONFIRM_REQUIRED);
    assert!(precheck(
        methods::ACCOUNT_REMOVE,
        &json!({"key": "github/github.com/a", "confirm": true})
    )
    .is_ok());
}

#[test]
fn import_dispatches_by_table_and_rejects_unknown_tools() {
    let err = precheck(methods::ONBOARD_CLI_IMPORT, &json!({"platform": "gitee"})).unwrap_err();
    assert_eq!(err.code, codes::FORGE_IMPORT_UNSUPPORTED);
    let err = precheck(methods::ONBOARD_CLI_IMPORT, &json!({"platform": "nope"})).unwrap_err();
    assert_eq!(err.code, codes::FORGE_IMPORT_UNSUPPORTED);
    // 表里没声明 reference 的工具给了 reference：拒绝。
    let err = precheck(
        methods::ONBOARD_CLI_IMPORT,
        &json!({"platform": "gitlab", "reference": true}),
    )
    .unwrap_err();
    assert_eq!(err.code, codes::FORGE_IMPORT_UNSUPPORTED);
    let ok = import_options(&json!({"platform": "github", "reference": true})).unwrap();
    assert!(ok.reference);
    assert_eq!(ok.host, "github.com", "不给 host 取平台默认主机");
}

#[test]
fn insecure_import_needs_a_second_confirmation() {
    let params =
        json!({"platform": "gitlab", "host": "http://git.lan", "allow_insecure_http": true});
    let err = precheck(methods::ONBOARD_CLI_IMPORT, &params).unwrap_err();
    assert_eq!(err.code, MANAGE_CONFIRM_REQUIRED);
    let mut confirmed = params.clone();
    confirmed["confirm"] = json!(true);
    assert!(precheck(methods::ONBOARD_CLI_IMPORT, &confirmed).is_ok());
}

#[test]
fn importer_list_comes_from_the_table() {
    let list = importers();
    let items = list[fields::IMPORTERS].as_array().unwrap();
    assert_eq!(items.len(), onboard::IMPORTERS.len());
    for item in items {
        assert!(item[fields::DISPLAY_NAME].as_str().is_some());
        assert!(item[fields::PARAMS]
            .as_array()
            .unwrap()
            .contains(&json!("host")));
    }
}
