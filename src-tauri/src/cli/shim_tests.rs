//! cli-bin shim：名字校验、文件内容、随登记表增删改同步、只动带标记的文件、Agent PATH 下按名字可调用，
//! 以及「npm-global 是否进 Agent PATH」开关两种取值下停用 / 启用的可调用性。真机透传用例 `#[ignore]`。

use super::exe_name::resolve_executable_on_disk;
use super::filter::invocation;
use super::service;
use super::service_tests::Recorder;
use super::shim::{content, eligible, is_safe_name, plan, shim_path, sync_dir, SHIM_MARKER};
use super::store;
use super::types::{CliToolEntry, CliToolStatus};
use crate::runtime_bin::{build_agent_shell_path_with, cli_bin_dir, npm_global_bin_dir};
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const TOOL: &str = "se-shim-tool";
const PATHEXT: &str = ".exe;.cmd";

fn entry(name: &str, path: &Path, enabled: bool) -> CliToolEntry {
    CliToolEntry {
        path: Some(path.display().to_string()),
        enabled,
        status: CliToolStatus::Installed,
        ..service::blank_for_tests(name)
    }
}

/// 带空格目录下的假可执行文件（只用来当 shim 目标，不运行）。
fn fake_exe(dir: &Path, file: &str) -> PathBuf {
    let spaced = dir.join("Program Files").join("se tool");
    std::fs::create_dir_all(&spaced).unwrap();
    let exe = spaced.join(file);
    std::fs::write(&exe, b"x").unwrap();
    exe
}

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
fn only_safe_names_get_a_shim() {
    for ok in ["jq", "lark-cli", "my_tool.v2", "com10", "Gh"] {
        assert!(is_safe_name(ok), "{ok}");
    }
    for bad in [
        "", "con", "CON", "nul.txt", "com1", "LPT9", "aux", "a..b", "x.", "bad name", "../x",
        "a/b", "a\\b", "c:x", "-x", "node", "NPM", "git", "python", "pip3", "corepack",
    ] {
        assert!(!is_safe_name(bad), "{bad}");
    }
}

#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "Windows 语义：.cmd 内容；mac 的 POSIX shim 见 shim_macos_tests.rs"
)]
fn content_is_marker_setlocal_call_and_exit_code() {
    let body = content(Path::new(r"C:\Tools 50%\a&b\tool.exe"));
    assert_eq!(
        body,
        format!(
            "{SHIM_MARKER}\r\n@setlocal DisableDelayedExpansion\r\n@\"C:\\Tools 50%%\\a&b\\tool.exe\" %*\r\n@exit /b %ERRORLEVEL%\r\n"
        )
    );
}

#[cfg(windows)]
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

#[test]
fn redetected_path_rewrites_the_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let old = fake_exe(tools.path(), "old.exe");
    let new = fake_exe(tools.path(), "new.exe");
    sync_dir(&cli_bin, &[entry(TOOL, &old, true)]).unwrap();
    sync_dir(&cli_bin, &[entry(TOOL, &new, true)]).unwrap();
    let body = std::fs::read_to_string(shim_path(user.path(), TOOL)).unwrap();
    assert_eq!(body, content(&new));
}

#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "Windows 语义：退回文件名；mac 退回绝对路径，见 shim_macos_tests.rs"
)]
fn ineligible_entries_get_no_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let exe = fake_exe(tools.path(), "x.exe");
    let mut broken = entry("broken", &exe, true);
    broken.status = CliToolStatus::Error;
    let mut relative = entry("relative", &exe, true);
    relative.path = Some("tools\\x.exe".to_owned());
    let mut npx = entry("say", &exe, true);
    npx.npx_spec = Some("cowsay@1.6.0".to_owned());
    npx.status = CliToolStatus::OnDemand;
    let inside = entry("loop", &cli_bin.join("loop.cmd"), true);
    let entries = [
        broken,
        relative,
        npx,
        inside,
        entry("off", &exe, false),
        entry("git", &exe, true),
        entry("con", &exe, true),
    ];
    assert!(plan(&entries, &cli_bin).is_empty());
    sync_dir(&cli_bin, &entries).unwrap();
    assert!(
        !cli_bin.exists(),
        "nothing to write, cli-bin is not even created"
    );
    // 与内置命令同名：不生成 shim，invocation 退回登记路径的文件名，不会把 `git` 指向别处。
    assert!(!eligible(&entries[5]));
    assert_eq!(invocation(&entries[5]), "x.exe");
}

#[test]
fn only_marked_shims_are_touched() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    std::fs::create_dir_all(&cli_bin).unwrap();
    let user_file = cli_bin.join(format!("{TOOL}.cmd"));
    std::fs::write(&user_file, "@echo mine\r\n").unwrap();
    let other = cli_bin.join("other.cmd");
    std::fs::write(&other, "@echo other\r\n").unwrap();
    let stale = cli_bin.join("stale.cmd");
    std::fs::write(&stale, content(Path::new(r"C:\gone.exe"))).unwrap();
    let notes = cli_bin.join("notes.txt");
    std::fs::write(&notes, SHIM_MARKER).unwrap();

    let exe = fake_exe(tools.path(), "t.exe");
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    assert_eq!(
        std::fs::read_to_string(&user_file).unwrap(),
        "@echo mine\r\n"
    );
    assert!(other.exists() && notes.exists());
    assert!(!stale.exists(), "our stale shim is removed");
}

#[test]
fn names_differing_only_in_case_share_one_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let (a, b) = (
        fake_exe(tools.path(), "a.exe"),
        fake_exe(tools.path(), "b.exe"),
    );
    let wanted = plan(
        &[entry("Tool", &a, true), entry("tool", &b, true)],
        &cli_bin,
    );
    assert_eq!(wanted.len(), 1);
    assert_eq!(wanted.values().next().unwrap().1, content(&a));
}

/// 服务层：读索引时补齐 shim，停用（写盘）后立即删除。
#[tokio::test]
async fn index_and_writes_keep_shims_in_sync() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "svc.exe");
    store::save(user.path(), &mut [entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    let index = service::index(user.path()).unwrap();
    assert!(shim.exists());
    assert_eq!(index.tools[0].invocation, TOOL);
    let rec = Recorder::default();
    service::set_enabled(user.path(), TOOL, false, &rec.notify())
        .await
        .unwrap();
    assert!(!shim.exists());
    assert!(service::index(user.path()).unwrap().tools.is_empty());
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
#[cfg(windows)]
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
#[cfg(windows)]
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
#[cfg(windows)]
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
