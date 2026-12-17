//! `/manage catalog`：字面值钉死、参数解析、确认卡如实列出计划、看过的哈希只用一次、入口跟能力走。

use std::sync::mpsc;

use super::*;
use crate::app::Screen;
use crate::bridge::Fallback;
use crate::protocol::host_info::HostInfo;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

#[test]
fn wire_literals_match_the_host() {
    assert_eq!(methods::LIST, "cli.catalog.list");
    assert_eq!(methods::PLAN, "cli.catalog.plan");
    assert_eq!(methods::INSTALL, "cli.catalog.install");
    assert_eq!(CAPABILITY, "cli.catalog");
    assert_eq!(codes::PLAN_STALE, "TUI_BRIDGE_CLI_CATALOG_PLAN_STALE");
    assert_eq!(fields::PLAN_HASH, "plan_hash");
    assert_eq!(risks::RUNS_INSTALL_SCRIPTS, "runs_install_scripts");
}

#[test]
fn parses_list_plan_and_confirmed_install() {
    assert_eq!(parse(""), Some(CatalogArgs::List));
    assert_eq!(parse("glab"), Some(CatalogArgs::Plan("glab".to_owned())));
    assert_eq!(
        parse(&format!("glab {CONFIRM_WORD}")),
        Some(CatalogArgs::Install("glab".to_owned()))
    );
    assert_eq!(parse("glab maybe"), None);
    assert_eq!(parse("glab yes extra"), None);
}

#[test]
fn plan_card_lists_source_version_command_and_risk() {
    let plan = json!({
        "catalogId": "glab", "command": "C:\\winget.exe",
        "args": ["install", "--id", "GLab.GLab", "--version", "1.57.0"],
        "source": "winget", "version": "1.57.0",
        "installEnvNames": ["NPM_CONFIG_REGISTRY"],
        "risk": ["runs_install_scripts", "something_new"],
    });
    let lines = plan_lines("glab", &plan);
    let joined = lines.join("\n");
    assert!(joined.contains("C:\\winget.exe install --id GLab.GLab --version 1.57.0"));
    assert!(joined.contains("1.57.0") && joined.contains("winget"));
    assert!(joined.contains("NPM_CONFIG_REGISTRY"));
    assert!(joined.contains(&t("tui:cliCatalog.risk.runsInstallScripts")));
    assert!(joined.contains("something_new"), "不认识的风险码照原样列出");
    assert!(lines.contains(&t("tui:cliCatalog.plan.safeguards")));
    assert!(!lines.contains(&t("tui:cliCatalog.plan.noRisk")));

    let quiet = plan_lines("glab", &json!({"command": "npm", "args": [], "risk": []}));
    assert!(quiet.contains(&t("tui:cliCatalog.plan.noRisk")));
}

/// 进程内的「看过的计划」是静态量：动它的断言都放在这一条里。
#[test]
fn shown_hash_is_bound_to_the_entry_and_used_once() {
    remember("glab", "h1");
    assert_eq!(take_shown("dws"), None, "别的条目不认");
    assert_eq!(take_shown("glab"), Some("h1".to_owned()));
    assert_eq!(take_shown("glab"), None, "装一次确认一次");

    // 没看过计划就确认：不直接装（没连接时拉计划失败，按错误收场）。
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": [CAPABILITY]}}));
    app.cli_catalog_command(&format!("glab {CONFIRM_WORD}"));
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(crate::transcript::Block::Error { .. })
    ));

    // 宿主没列能力：只提示升级。
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.host = HostInfo::parse(&json!({"host": {"capabilities": []}}));
    app.cli_catalog_command("");
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t("tui:threads.needUpgrade"))
    );
}
