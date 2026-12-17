//! 推荐目录数据：内置条目全部合格、id / 命令名唯一、glab 的凭据约束（§A8）、校验能拒绝坏数据、
//! 带身份条目与 `cli/identity_rules.json`（写 / 禁用规则唯一来源）一一对应。

use super::types::{AuthSuccess, CatalogItem, CliCatalogEntry, LoginSpec};
use super::{all, cli_entries, find, find_cli, hits_denied, own_argvs, parse, preset_summary};
use super::{scan_names, version, CATALOG_SOURCES};
use crate::cli::codes::LOCAL_CLI_CATALOG_NOT_FOUND;
use crate::cli::identity_rules::{self, KIND_CLI, KIND_REMOTE_MCP};
use crate::cli::install::dto::InstallSource;
use serde_json::{json, Value};

const GLAB: &str = "glab";
const LARK: &str = "lark-cli";
const DWS: &str = "dws";
const LINEAR: &str = "linear-mcp";
const VERSION_PROBE: &str = "--version";
/// glab 绝不能把令牌写成明文（§A8）。
const INSECURE_STORAGE: &str = "--insecure-storage";

fn cli(id: &str) -> &'static CliCatalogEntry {
    find_cli(id).expect("catalog cli entry")
}

fn raw(file: &str) -> &'static str {
    CATALOG_SOURCES
        .iter()
        .find(|(name, _)| *name == file)
        .map(|(_, raw)| *raw)
        .expect("source")
}

fn mutated(file: &str, edit: impl FnOnce(&mut Value)) -> String {
    let mut json: Value = serde_json::from_str(raw(file)).expect("json");
    edit(&mut json);
    json.to_string()
}

#[test]
fn every_built_in_entry_parses_and_none_is_skipped() {
    for (file, raw) in CATALOG_SOURCES {
        parse(raw).unwrap_or_else(|error| panic!("{file}: {error}"));
    }
    assert_eq!(all().len(), CATALOG_SOURCES.len());
    let ids: Vec<&str> = all().iter().map(CatalogItem::id).collect();
    assert_eq!(ids, [LARK, DWS, GLAB, LINEAR]);
}

#[test]
fn ids_and_bins_are_unique() {
    let mut ids: Vec<&str> = all().iter().map(CatalogItem::id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), all().len());
    let mut bins: Vec<&str> = scan_names().collect();
    bins.sort_unstable();
    bins.dedup();
    assert_eq!(bins.len(), cli_entries().count());
}

#[test]
fn kinds_split_cli_and_remote_mcp() {
    assert_eq!(cli_entries().count(), 3);
    let Ok(CatalogItem::RemoteMcp(linear)) = find(LINEAR) else {
        panic!("linear is a remote MCP entry");
    };
    assert!(linear.url.starts_with("https://"));
    assert!(linear.identity_bearing && linear.per_workspace);
    assert!(!linear.required_tools.is_empty());
    let error = find_cli(LINEAR).expect_err("remote entry is not a cli");
    assert_eq!(error.code, Some(LOCAL_CLI_CATALOG_NOT_FOUND));
    let missing = find("nope").expect_err("missing");
    assert_eq!(missing.code, Some(LOCAL_CLI_CATALOG_NOT_FOUND));
}

#[test]
fn glab_is_the_winget_entry_pending_p0_with_terminal_login() {
    let glab = cli(GLAB);
    assert_eq!(glab.source, InstallSource::Winget);
    assert_eq!(glab.package, "GLab.GLab");
    assert!(glab.identity_bearing);
    assert!(glab
        .pending_verification
        .iter()
        .any(|field| field == "package"));
    assert_eq!(
        glab.login,
        LoginSpec::Terminal {
            argv: vec!["auth".into(), "login".into()]
        }
    );
    assert_eq!(glab.auth_status.argv, ["auth", "status"]);
    assert_eq!(glab.auth_status.success, AuthSuccess::ExitCode);
}

#[test]
fn glab_never_uses_insecure_storage_and_drops_token_variables() {
    let glab = cli(GLAB);
    for argv in own_argvs(glab) {
        assert!(!argv.iter().any(|arg| arg == INSECURE_STORAGE), "{argv:?}");
    }
    for name in ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"] {
        assert!(glab.clear_env.iter().any(|env| env == name), "{name}");
        assert!(!glab.run_env.contains_key(name), "{name}");
    }
    let insecure: Vec<String> = ["auth", "login", INSECURE_STORAGE]
        .map(str::to_owned)
        .to_vec();
    assert!(hits_denied(glab, &insecure));
}

#[test]
fn denied_prefixes_match_whole_words_only() {
    let glab = cli(GLAB);
    let argv = |args: &[&str]| args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
    assert!(hits_denied(glab, &argv(&["auth", "logout"])));
    assert!(hits_denied(
        glab,
        &argv(&["auth", "logout", "--hostname", "x"])
    ));
    assert!(!hits_denied(glab, &argv(&["auth", "logoutx"])));
    assert!(!hits_denied(glab, &argv(&["auth", "login"])));
    assert!(!hits_denied(glab, &argv(&["issue", "list"])));
    // 规则来自 identity_rules.json：旗标不必紧跟前缀，`--yes` / `-y` 在任何位置都禁。
    assert!(hits_denied(
        glab,
        &argv(&["auth", "login", "--hostname", "h", INSECURE_STORAGE])
    ));
    assert!(hits_denied(cli(DWS), &argv(&["event", "subscribe"])));
    assert!(hits_denied(cli(DWS), &argv(&["upgrade"])));
    assert!(hits_denied(cli(LARK), &argv(&["task", "+list", "--yes"])));
    assert!(!hits_denied(
        cli(LARK),
        &argv(&["auth", "status", "--json"])
    ));
}

#[test]
fn identity_bearing_entries_match_identity_rules_one_to_one() {
    let rules = &identity_rules::rules().entries;
    let bearing = |item: &CatalogItem| match item {
        CatalogItem::Cli(entry) => entry.identity_bearing,
        CatalogItem::RemoteMcp(entry) => entry.identity_bearing,
    };
    for item in all().iter().filter(|item| bearing(item)) {
        let id = item.id();
        let rule = rules.iter().find(|rule| rule.id == id).unwrap_or_else(|| {
            panic!("{id}: 目录标了 identity_bearing，identity_rules.json 里没有")
        });
        assert!(rule.identity_bearing, "{id}");
        match item {
            CatalogItem::Cli(entry) => {
                assert_eq!(rule.kind, KIND_CLI, "{id}");
                assert!(
                    rule.programs.contains(&entry.bin),
                    "{id}: bin 不在 programs 里"
                );
                if entry.source == InstallSource::Npm {
                    assert!(
                        rule.packages.contains(&entry.package),
                        "{id}: npm 包名不在 packages 里"
                    );
                }
                let probe = format!("{} {VERSION_PROBE}", entry.bin);
                assert!(identity_rules::classify(&probe).hit(), "{id}");
            }
            CatalogItem::RemoteMcp(entry) => {
                assert_eq!(rule.kind, KIND_REMOTE_MCP, "{id}");
                assert!(
                    identity_rules::mcp_identity_bearing(Some(&entry.url), &[]),
                    "{id}"
                );
            }
        }
    }
    for rule in rules.iter().filter(|rule| rule.identity_bearing) {
        let item = find(&rule.id)
            .unwrap_or_else(|_| panic!("{}: identity_rules.json 有，目录里没有", rule.id));
        assert!(bearing(item), "{}: 目录没标 identity_bearing", rule.id);
    }
}

#[test]
fn cli_entries_lock_a_supported_exact_version() {
    for entry in cli_entries() {
        assert!(version::is_exact(&entry.version), "{}", entry.id);
        assert!(
            version::is_supported(Some(&entry.version), &entry.supported),
            "{}",
            entry.id
        );
        assert!(entry.identity_bearing, "{}", entry.id);
        assert_eq!(
            preset_summary(&entry.bin),
            Some(entry.preset_summary.as_str())
        );
    }
    assert_eq!(
        cli(DWS)
            .install_env
            .get("DWS_NO_SKILLS")
            .map(String::as_str),
        Some("1")
    );
    let lark = cli(LARK);
    assert_eq!(lark.package, "@larksuite/cli");
    assert!(matches!(
        lark.login,
        LoginSpec::DeviceCode { setup: Some(_), .. }
    ));
}

#[test]
fn validation_rejects_bad_entries() {
    type Edit = Box<dyn FnOnce(&mut Value)>;
    let set = |pointer: &'static str, value: Value| -> Edit {
        Box::new(move |json: &mut Value| *json.pointer_mut(pointer).expect("field") = value)
    };
    let cases: [(&str, Edit); 5] = [
        ("latest version", set("/version", json!("latest"))),
        ("out of range", set("/version", json!("2.0.0"))),
        ("other probe", set("/version_probe", json!(["-v"]))),
        ("bad bin", set("/bin", json!("../glab"))),
        (
            "denied login",
            set("/login/argv", json!(["auth", "logout"])),
        ),
    ];
    for (case, edit) in cases {
        assert!(parse(&mutated("glab.json", edit)).is_err(), "{case}");
    }
    assert!(parse("{\"kind\":\"cli\"}").is_err());
    assert!(parse("{\"kind\":\"other\",\"id\":\"x\"}").is_err());
}

#[test]
fn duplicate_ids_or_bins_are_skipped_on_load() {
    let glab = raw("glab.json");
    let renamed = mutated("glab.json", |json: &mut Value| json["id"] = json!("glab-2"));
    let items = super::load(&[
        ("a.json", glab),
        ("b.json", glab),
        ("c.json", renamed.as_str()),
    ]);
    assert_eq!(items.len(), 1, "same id and same bin are both rejected");
}
