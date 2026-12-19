//! cli-bin shim 里只在 Windows 上跑的用例（cmd 格式要靠 Windows 的按名查找和 cmd / PowerShell 才验得了）：
//! Agent PATH 下按名字可调用、「npm-global 是否进 Agent PATH」开关两种取值下停用 / 启用的可调用性。
//! 真机透传用例 `#[ignore]`。文件层面的用例和夹具在 [`super::shim_tests`]。

use super::exe_name::resolve_executable_on_disk;
use super::service;
use super::service_tests::Recorder;
use super::shim_tests::{content, entry, fake_exe, shim_path, sync_dir, TOOL};
use super::store;
use crate::runtime_bin::{build_agent_shell_path_with, cli_bin_dir, npm_global_bin_dir};
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const PATHEXT: &str = ".exe;.cmd";

/// Agent PATH 下按名字解析（系统 PATH 留空，只看应用自有目录）。
fn resolve_in_agent_path(
    user_root: &Path,
    name: &str,
    include_npm_global: bool,
) -> Option<PathBuf> {
    let res = tempdir().unwrap();
    let path = build_agent_shell_path_with(res.path(), user_root, None, include_npm_global);
    resolve_executable_on_disk(name, path.to_str(), Some(PATHEXT))
}

#[test]
fn enabling_creates_a_callable_shim_and_disabling_removes_it() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "tool-bin.exe");
    let cli_bin = cli_bin_dir(user.path());
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    assert_eq!(std::fs::read_to_string(&shim).unwrap(), content(&exe));
    assert_eq!(
        resolve_in_agent_path(user.path(), TOOL, true),
        Some(shim.clone())
    );

    sync_dir(&cli_bin, &[entry(TOOL, &exe, false)]).unwrap();
    assert!(!shim.exists(), "disabled CLI keeps no shim");
    assert_eq!(resolve_in_agent_path(user.path(), TOOL, true), None);

    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    sync_dir(&cli_bin, &[]).unwrap();
    assert!(!shim.exists(), "removed CLI keeps no shim");
}

/// 经 npm 装进 npm-global 的 CLI（`<name>.cmd` 在 prefix 里）。
fn npm_installed(user_root: &Path) -> PathBuf {
    let bin = npm_global_bin_dir(user_root);
    std::fs::create_dir_all(&bin).unwrap();
    let file = bin.join(format!("{TOOL}.cmd"));
    std::fs::write(&file, b"@echo npm\r\n").unwrap();
    file
}

/// 开关为 true（现状）：npm-global 在 Agent PATH 上，停用的 npm CLI 没有 shim、不进索引，但仍能按名字解析。
#[tokio::test]
async fn switch_on_disabled_npm_cli_still_resolves_but_has_no_shim_or_index() {
    let user = tempdir().unwrap();
    let installed = npm_installed(user.path());
    store::save(user.path(), &mut [entry(TOOL, &installed, false)]).unwrap();
    assert!(service::index(user.path()).unwrap().tools.is_empty());
    assert!(!shim_path(user.path(), TOOL).exists());
    let found = resolve_in_agent_path(user.path(), TOOL, true);
    assert_eq!(found, Some(installed));
}

/// 开关为 false（备选方案）：停用的 npm CLI 按名字解析失败，启用后靠 shim 解析到。
#[tokio::test]
async fn switch_off_only_enabled_npm_clis_resolve_through_the_shim() {
    let user = tempdir().unwrap();
    let installed = npm_installed(user.path());
    store::save(user.path(), &mut [entry(TOOL, &installed, false)]).unwrap();
    service::index(user.path()).unwrap();
    assert_eq!(resolve_in_agent_path(user.path(), TOOL, false), None);
    let rec = Recorder::default();
    service::set_enabled(user.path(), TOOL, true, &rec.notify())
        .await
        .unwrap();
    let shim = shim_path(user.path(), TOOL);
    assert_eq!(resolve_in_agent_path(user.path(), TOOL, false), Some(shim));
}

/// 真机透传：shim 指向本机 node，脚本把收到的参数逐行回显，并以 7 退出。
/// PowerShell 与 cmd 两种调用；cmd 只解释未加引号的元字符，所以 cmd 侧参数都加引号。
/// 已知透传不了的（PowerShell 传不带空格的 `x|y` `a&b` `c^d` `<in>`、`%PATH%` 被展开、PS 5.1 丢 `"`）
/// 不在这里断言，见 docs 已知限制。
#[test]
#[ignore = "needs node.exe on PATH; runs real cmd / powershell"]
fn real_shim_passes_arguments_and_exit_code() {
    use std::os::windows::process::CommandExt;
    const ECHO_JS: &str = "process.argv.slice(2).forEach(a => console.log(a)); process.exit(7);";
    let host = std::env::var("PATH").unwrap_or_default();
    let Some(node) = resolve_executable_on_disk("node", Some(host.as_str()), Some(".exe")) else {
        eprintln!("node not found, skipped");
        return;
    };
    let (user, work) = (tempdir().unwrap(), tempdir().unwrap());
    let script = work.path().join("echo.js");
    std::fs::write(&script, ECHO_JS).unwrap();
    sync_dir(&cli_bin_dir(user.path()), &[entry(TOOL, &node, true)]).unwrap();
    let path = format!("{};{host}", cli_bin_dir(user.path()).display());
    let script = script.display().to_string();
    let lines = |out: std::process::Output| {
        assert_eq!(out.status.code(), Some(7), "exit code passes through");
        let text = String::from_utf8_lossy(&out.stdout).replace('\r', "");
        text.lines().map(str::to_owned).collect::<Vec<_>>()
    };

    let ps_args = ["a b", "50%", "e!f", "tail\\", "x | y", "a & b"];
    let quoted: Vec<String> = ps_args.iter().map(|a| format!("'{a}'")).collect();
    let ps = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(format!(
            "& {TOOL} '{script}' {}; exit $LASTEXITCODE",
            quoted.join(" ")
        ))
        .env("PATH", &path)
        .output()
        .unwrap();
    assert_eq!(lines(ps), ps_args);

    let cmd_args = ["a b", "x|y", "a&b", "c^d", "<in>", "50%", "e!f", "q\\\"q"];
    let raw: Vec<String> = cmd_args.iter().map(|a| format!("\"{a}\"")).collect();
    let cmd = std::process::Command::new("cmd.exe")
        .raw_arg(format!("/d /c {TOOL} \"{script}\" {}", raw.join(" ")))
        .env("PATH", &path)
        .output()
        .unwrap();
    let expected = ["a b", "x|y", "a&b", "c^d", "<in>", "50%", "e!f", "q\"q"];
    assert_eq!(lines(cmd), expected);
}
