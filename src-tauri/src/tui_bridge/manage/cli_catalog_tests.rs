//! `cli.catalog.*`：字面值钉死（客户端逐字照抄）、安装前的纯校验、计划与过期错误的形状。

use serde_json::json;

use super::*;
use crate::tui_bridge::manage::handles;
use crate::tui_bridge::protocol::cli_catalog::capabilities;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

fn view() -> CliCatalogPlanView {
    CliCatalogPlanView {
        catalog_id: "glab".to_owned(),
        command: "C:\\winget.exe".to_owned(),
        args: vec![
            "install".to_owned(),
            "--version".to_owned(),
            "1.57.0".to_owned(),
        ],
        source: "winget".to_owned(),
        version: "1.57.0".to_owned(),
        install_env_names: Vec::new(),
        risk: Vec::new(),
    }
}

#[test]
fn wire_literals_match_the_client() {
    assert_eq!(methods::LIST, "cli.catalog.list");
    assert_eq!(methods::PLAN, "cli.catalog.plan");
    assert_eq!(methods::INSTALL, "cli.catalog.install");
    assert_eq!(capabilities::CATALOG, "cli.catalog");
    assert_eq!(codes::PLAN_STALE, "TUI_BRIDGE_CLI_CATALOG_PLAN_STALE");
    assert_eq!(fields::PLAN_HASH, "plan_hash");
    for method in [methods::LIST, methods::PLAN, methods::INSTALL] {
        assert!(method.starts_with(PREFIX), "{method}");
        assert!(handles(method), "{method} 归管理面分派");
    }
}

#[test]
fn install_needs_confirm_and_the_shown_plan_hash() {
    let error = precheck(&json!({"id": "glab", "plan_hash": "abc"})).expect_err("no confirm");
    assert_eq!(error.code, manage_codes::MANAGE_CONFIRM_REQUIRED);
    let error = precheck(&json!({"id": "glab", "confirm": true})).expect_err("no hash");
    assert_ne!(error.code, manage_codes::MANAGE_CONFIRM_REQUIRED);
    assert!(precheck(&json!({"id": "glab", "confirm": true, "plan_hash": "abc"})).is_ok());
}

#[test]
fn plan_and_stale_error_carry_the_same_shape() {
    let shown = plan_json(&view(), "h1");
    assert_eq!(shown[fields::PLAN_HASH], "h1");
    assert_eq!(shown[fields::PLAN]["catalogId"], "glab");
    assert_eq!(shown[fields::PLAN]["version"], "1.57.0");
    let error = plan_stale(&view(), "h2");
    assert_eq!(error.code, codes::PLAN_STALE);
    let extra = &error.detail.extra;
    assert_eq!(extra[fields::PLAN_HASH], "h2");
    assert_eq!(extra[fields::PLAN]["catalogId"], "glab");
}
