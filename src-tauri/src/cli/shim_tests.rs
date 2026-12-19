//! cli-bin shim：名字校验、文件内容、随登记表增删改同步、只动带标记的文件。
//!
//! 这里的用例针对 cmd 格式（[`CMD_SHIM`]），在任何系统上都跑；经服务层的用例用这台机器的格式
//! （[`HOST_SHIM`]）。只在 Windows 上跑的（Agent PATH 下按名字解析、「npm-global 是否进 Agent PATH」开关、
//! 真机透传）在 `shim_cmd_host_tests`，sh 格式的用例在 [`super::shim_sh_tests`]。

use super::filter::invocation;
use super::service;
use super::service_tests::Recorder;
use super::shim::{self, eligible, is_safe_name};
use super::shim_format::{CMD_SHIM, HOST_SHIM, SHIM_MARKER};
use super::store;
use super::types::{CliToolEntry, CliToolStatus};
use crate::runtime_bin::cli_bin_dir;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

pub(super) const TOOL: &str = "se-shim-tool";

pub(super) fn content(target: &Path) -> String {
    CMD_SHIM.content(target)
}

pub(super) fn sync_dir(cli_bin: &Path, entries: &[CliToolEntry]) -> std::io::Result<()> {
    shim::sync_dir(cli_bin, entries, &CMD_SHIM)
}

pub(super) fn shim_path(user_root: &Path, name: &str) -> PathBuf {
    shim::shim_path(user_root, name, &CMD_SHIM)
}

pub(super) fn entry(name: &str, path: &Path, enabled: bool) -> CliToolEntry {
    CliToolEntry {
        path: Some(path.display().to_string()),
        enabled,
        status: CliToolStatus::Installed,
        ..service::blank_for_tests(name)
    }
}

/// 带空格目录下的假可执行文件（只用来当 shim 目标，不运行）。
pub(super) fn fake_exe(dir: &Path, file: &str) -> PathBuf {
    let spaced = dir.join("Program Files").join("se tool");
    std::fs::create_dir_all(&spaced).unwrap();
    let exe = spaced.join(file);
    std::fs::write(&exe, b"x").unwrap();
    exe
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
fn content_is_marker_setlocal_call_and_exit_code() {
    let body = content(Path::new(r"C:\Tools 50%\a&b\tool.exe"));
    assert_eq!(
        body,
        format!(
            "{SHIM_MARKER}\r\n@setlocal DisableDelayedExpansion\r\n@\"C:\\Tools 50%%\\a&b\\tool.exe\" %*\r\n@exit /b %ERRORLEVEL%\r\n"
        )
    );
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
    assert!(shim::plan(&entries, &cli_bin, &CMD_SHIM).is_empty());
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
    let wanted = shim::plan(
        &[entry("Tool", &a, true), entry("tool", &b, true)],
        &cli_bin,
        &CMD_SHIM,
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
    let shim = shim::shim_path(user.path(), TOOL, HOST_SHIM);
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
