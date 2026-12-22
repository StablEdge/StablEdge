//! 保护清单 §51 在 mac 上 ignore 的 3 条 Windows 用例（按 `.cmd` + PATHEXT 或 `C:\` 盘符写的）的 mac 对应版本：
//! npm 全局 prefix 在 Unix 上是 `<prefix>/bin`、命令没有扩展名、内置 node 的命令在 `node/bin` 下。
//!
//! - `runtime_path_tests::tools_in_npm_prefix_survive_a_replaced_bundled_runtime`
//! - `cli::install::resolve_tests::installed_cli_survives_a_replaced_bundled_node`
//! - `cli::store::tests::entries_in_the_bundled_runtime_are_flagged`

use super::exe_name::resolve_executable_on_disk;
use super::install::locate::find_in;
use super::install::resolve::InstallEnv;
use super::service::blank_for_tests;
use super::store::mark_bundled_runtime;
use super::types::CliToolEntry;
use crate::runtime_bin::{npm_global_bin_dir, shell_path_prefix_dirs, DIR_NODE};
use crate::runtime_path::{agent_env_path, agent_shell_env, compose_search_path};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const TOOL: &str = "lark-cli";
const PROBE_TOOL: &str = "se-prefix-probe-tool";
const EXEC_MODE: u32 = 0o755;

/// 假的安装包资源目录：建好全部内置运行时目录。
fn fake_bundled(resource_dir: &Path) {
    for dir in shell_path_prefix_dirs(resource_dir) {
        std::fs::create_dir_all(dir).unwrap();
    }
}

/// npm 装进 prefix 的命令：`<prefix>/bin/<name>`，无扩展名、可执行。
fn install_tool(user_root: &Path, name: &str) -> PathBuf {
    let bin = npm_global_bin_dir(user_root);
    std::fs::create_dir_all(&bin).unwrap();
    let file = bin.join(name);
    std::fs::write(&file, b"#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(EXEC_MODE)).unwrap();
    file
}

/// 模拟升级：内置 node 目录被清掉后，装在 npm 全局 prefix 里的工具在两种 PATH 拼法下都能按名字找到。
#[test]
fn mac_tools_in_npm_prefix_survive_a_replaced_bundled_runtime() {
    let (res, user, host) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    fake_bundled(res.path());
    let installed = install_tool(user.path(), TOOL);
    std::fs::remove_dir_all(res.path().join(DIR_NODE)).unwrap();
    let existing = std::env::join_paths([host.path()]).unwrap();
    let joined = compose_search_path(Some(existing.as_os_str()), user.path(), Some(res.path()));
    let found = resolve_executable_on_disk(TOOL, joined.to_str(), None);
    assert_eq!(found, Some(installed.clone()));
    let env = agent_shell_env(res.path(), user.path(), Some(existing.as_os_str()));
    let found = resolve_executable_on_disk(TOOL, agent_env_path(&env).to_str(), None);
    assert_eq!(found, Some(installed));
}

/// 模拟升级：安装器的搜索 PATH（系统 → prefix → 内置）里，prefix 中的 CLI 仍能按名字找到。
#[test]
fn mac_installed_cli_survives_a_replaced_bundled_node() {
    let (res, user) = (tempdir().unwrap(), tempdir().unwrap());
    fake_bundled(res.path());
    let installed = install_tool(user.path(), PROBE_TOOL);
    std::fs::remove_dir_all(res.path().join(DIR_NODE)).unwrap();
    let env = InstallEnv::system(res.path(), user.path());
    let found = find_in(PROBE_TOOL, &env.path_var.expect("path"), None);
    assert_eq!(found, Some(installed));
}

fn at(name: &str, path: &Path) -> CliToolEntry {
    CliToolEntry {
        path: Some(path.display().to_string()),
        ..blank_for_tests(name)
    }
}

/// 装在内置 node（`node/bin`）里的有标；装在 npm-global、内置自带命令、npx 条目、没有路径、资源目录未知的无标。
#[test]
fn mac_entries_in_the_bundled_runtime_are_flagged() {
    let (res, user) = (
        Path::new("/Applications/StablEdge.app/Contents/Resources"),
        Path::new("/Users/u1/data"),
    );
    let node_bin = res.join(DIR_NODE).join("bin");
    let mut npx = at("say", &node_bin.join("npx"));
    npx.npx_spec = Some("cowsay@1.6.0".to_owned());
    let mut entries = vec![
        at("tsc", &node_bin.join("tsc")),
        at("tsc2", &npm_global_bin_dir(user).join("tsc")),
        at("npm", &node_bin.join("npm")),
        npx,
        blank_for_tests("bare"),
    ];
    entries[1].in_bundled_runtime = true;
    mark_bundled_runtime(&mut entries, Some(res));
    let flags: Vec<bool> = entries.iter().map(|e| e.in_bundled_runtime).collect();
    assert_eq!(flags, vec![true, false, false, false, false]);
    mark_bundled_runtime(&mut entries, None);
    assert!(entries.iter().all(|e| !e.in_bundled_runtime));
}
