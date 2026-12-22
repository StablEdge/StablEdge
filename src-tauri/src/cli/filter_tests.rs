//! 验收项（`w4a-cli-contract.md` §3.1）：`cli_list_available` 与 `/secure/cli/index` 用同一个筛选函数，
//! 对同一份登记表得出同一份名单与同一个 invocation；未启用、未找到、检测出错的条目都不出现，
//! npx 的 on_demand 算可用（契约 §2.1）。

use super::filter::{available, invocation, is_available};
use super::gateway_types::index_response;
use super::service;
use super::store;
use super::types::{CliToolEntry, CliToolSource, CliToolStatus};

fn entry(name: &str, enabled: bool, status: CliToolStatus) -> CliToolEntry {
    CliToolEntry {
        name: name.to_owned(),
        path: Some(format!("/usr/bin/{name}")),
        version: Some(format!("{name} 1.0")),
        summary: format!("{name} summary"),
        secret_env_names: vec![format!("{}_TOKEN", name.to_uppercase())],
        enabled,
        source: CliToolSource::Manual,
        status,
        last_checked_at: Some(1),
        npx_spec: None,
        npx_ignore_scripts: true,
        in_bundled_runtime: false,
        catalog_id: None,
    }
}

fn npx_entry(name: &str, spec: &str, ignore_scripts: bool, status: CliToolStatus) -> CliToolEntry {
    CliToolEntry {
        path: Some("/node/npx".to_owned()),
        npx_spec: Some(spec.to_owned()),
        npx_ignore_scripts: ignore_scripts,
        ..entry(name, true, status)
    }
}

fn mixed() -> Vec<CliToolEntry> {
    vec![
        entry("gh", true, CliToolStatus::Installed),
        entry("git", true, CliToolStatus::Installed),
        entry("disabled", false, CliToolStatus::Installed),
        entry("missing", true, CliToolStatus::NotFound),
        entry("broken", true, CliToolStatus::Error),
        entry("off_missing", false, CliToolStatus::NotFound),
        npx_entry("say", "cowsay@1.6.0", true, CliToolStatus::OnDemand),
        npx_entry(
            "say_scripts",
            "@scope/x@1.0.0-rc.1",
            false,
            CliToolStatus::OnDemand,
        ),
        npx_entry("say_broken", "cowsay@9.9.9", true, CliToolStatus::Error),
        CliToolEntry {
            enabled: false,
            ..npx_entry("say_off", "cowsay@1.6.0", true, CliToolStatus::OnDemand)
        },
    ]
}

const EXPECTED: &[&str] = &["gh", "git", "say", "say_scripts"];
const EXPECTED_INVOCATIONS: &[&str] = &[
    "gh",
    "git",
    "npx --yes --ignore-scripts cowsay@1.6.0",
    "npx --yes @scope/x@1.0.0-rc.1",
];

/// 有 shim 的条目给条目名；和内置命令同名（不生成 shim）时退回登记路径的文件名；没有路径时用条目名。
#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "Windows 语义：退回文件名；mac 退回绝对路径，见 shim_macos_tests.rs"
)]
fn invocation_is_shim_name_file_name_name_or_npx() {
    let tools = if cfg!(windows) { "C:\\tools" } else { "/tools" };
    let mut plain = entry("lark", true, CliToolStatus::Installed);
    plain.path = Some(format!("{tools}/lark-cli.exe"));
    assert_eq!(invocation(&plain), "lark");
    let mut git = entry("git", true, CliToolStatus::Installed);
    git.path = Some(format!("{tools}/git.exe"));
    assert_eq!(invocation(&git), "git.exe");
    plain.path = None;
    assert_eq!(invocation(&plain), "lark");
}

#[test]
fn predicate_is_enabled_and_installed_or_on_demand() {
    for item in mixed() {
        let expected = EXPECTED.contains(&item.name.as_str());
        assert_eq!(is_available(&item), expected, "{}", item.name);
    }
}

#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "Windows 语义：git 退回文件名；mac 退回绝对路径，见 shim_macos_tests.rs"
)]
fn command_and_index_paths_agree_on_the_same_registry() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut entries = mixed();
    store::save(dir.path(), &mut entries).expect("save");

    let from_command = service::list_available(dir.path()).expect("list_available");
    let from_index = service::index(dir.path()).expect("index");

    let command_names: Vec<&str> = from_command.iter().map(|t| t.name.as_str()).collect();
    let index_names: Vec<&str> = from_index.tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(command_names, EXPECTED);
    assert_eq!(index_names, command_names);
    let invocations: Vec<&str> = from_command.iter().map(|t| t.invocation.as_str()).collect();
    assert_eq!(invocations, EXPECTED_INVOCATIONS);
    for (cmd, idx) in from_command.iter().zip(&from_index.tools) {
        assert_eq!(cmd.summary, idx.summary);
        assert_eq!(cmd.secret_env_names, idx.secret_env_names);
        assert_eq!(cmd.invocation, idx.invocation);
    }
    // 两条路径都等于直接调用唯一筛选函数的结果。
    let loaded = store::load(dir.path()).expect("load");
    assert_eq!(from_command, available(&loaded));
    assert_eq!(from_index, index_response(&loaded));
}

/// 结构守卫：网关投影与服务层都经 `filter::available` 取名单，命令与路由各自只调服务层的那一个入口；
/// 任何一侧另写筛选条件（`.enabled &&` / `CliToolStatus::Installed` 比较）都会被拦下。
#[test]
fn both_entry_points_route_through_the_single_filter() {
    let gateway = include_str!("gateway_types.rs");
    let service_src = include_str!("service.rs");
    let command = include_str!("../commands/cli.rs");
    let route = include_str!("../security/server/routes/cli.rs");
    assert!(gateway.contains("filter::available(entries)"));
    assert!(service_src.contains("filter::available(&store::load(user_root)?)"));
    assert!(service_src.contains("index_response(&store::load(user_root)?)"));
    assert!(command.contains("service::list_available("));
    assert!(route.contains("service::index("));
    let installed = ["CliToolStatus::", "Installed"].concat();
    for (file, text) in [
        ("gateway_types.rs", gateway),
        ("service.rs", service_src),
        ("commands/cli.rs", command),
        ("routes/cli.rs", route),
    ] {
        assert!(!text.contains(".enabled &&"), "{file} filters on its own");
        assert!(
            !text.contains(&format!("== {installed}")),
            "{file} filters on its own"
        );
    }
}
