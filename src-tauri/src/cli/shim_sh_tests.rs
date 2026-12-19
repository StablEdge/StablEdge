//! sh 格式的 shim（[`SH_SHIM`]，Windows 以外的系统用）：文件内容、文件名没有扩展名、只动开头对得上的文件、
//! 用户的同名文件（含读不出来的）不覆盖、文件名区分大小写、可执行权限。
//! 文件层面的用例在任何系统上都跑；权限位和真实执行只在 unix 上跑。夹具在 [`super::shim_tests`]。

use super::shim::{plan, shim_path, sync_dir};
use super::shim_format::{CMD_SHIM, HOST_SHIM, SH_SHIM, SH_SHIM_HEAD};
use super::shim_tests::{entry, fake_exe};
use crate::runtime_bin::cli_bin_dir;
use std::path::Path;
use tempfile::tempdir;

const TOOL: &str = "se-shim-tool";
const USER_SCRIPT: &str = "#!/bin/sh\necho mine\n";
/// 不是文本的用户文件（按 UTF-8 读不出来）。
const USER_BINARY: &[u8] = &[0x7f, b'E', b'L', b'F', 0xff, 0xfe, 0x00];

#[test]
fn content_is_shebang_marker_and_exec_with_single_quotes_escaped() {
    let body = SH_SHIM.content(Path::new("/opt/it's here/50% $HOME `x`/tool"));
    let call = r#"exec '/opt/it'\''s here/50% $HOME `x`/tool' "$@""#;
    assert_eq!(body, format!("#!/bin/sh\n# stabledge-cli-shim\n{call}\n"));
    assert!(!body.contains('\r'));
    assert_eq!(SH_SHIM.file_name(TOOL), TOOL);
    assert_eq!(CMD_SHIM.file_name(TOOL), format!("{TOOL}.cmd"));
}

/// 这台机器用哪种格式：Windows 是 cmd，其余是 sh。
#[test]
fn host_format_follows_the_operating_system() {
    let expected = if cfg!(windows) { &CMD_SHIM } else { &SH_SHIM };
    assert_eq!(HOST_SHIM.file_name(TOOL), expected.file_name(TOOL));
    assert_eq!(HOST_SHIM.head, expected.head);
}

#[test]
fn enabling_writes_an_extensionless_shim_and_disabling_removes_it() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "tool-bin");
    let cli_bin = cli_bin_dir(user.path());
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)], &SH_SHIM).unwrap();
    let shim = shim_path(user.path(), TOOL, &SH_SHIM);
    assert_eq!(shim.file_name().and_then(|f| f.to_str()), Some(TOOL));
    let body = || std::fs::read_to_string(&shim).unwrap();
    assert_eq!(body(), SH_SHIM.content(&exe));
    // 没留下临时文件。
    assert_eq!(std::fs::read_dir(&cli_bin).unwrap().count(), 1);

    let moved = fake_exe(tools.path(), "tool-bin-2");
    sync_dir(&cli_bin, &[entry(TOOL, &moved, true)], &SH_SHIM).unwrap();
    assert_eq!(body(), SH_SHIM.content(&moved));

    sync_dir(&cli_bin, &[entry(TOOL, &moved, false)], &SH_SHIM).unwrap();
    assert!(!shim.exists(), "disabled CLI keeps no shim");
}

/// 没有扩展名可认，只凭文件开头判断：开头两行都对得上的才是我们的。
#[test]
fn only_files_starting_with_our_head_are_touched() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    std::fs::create_dir_all(&cli_bin).unwrap();
    let user_file = cli_bin.join(TOOL);
    std::fs::write(&user_file, USER_SCRIPT).unwrap();
    let binary = cli_bin.join("binary-tool");
    std::fs::write(&binary, USER_BINARY).unwrap();
    // 只有标记行、没有解释器行：不是我们写的。
    let marker_only = cli_bin.join("notes");
    std::fs::write(&marker_only, format!("{}\n", SH_SHIM_HEAD[1])).unwrap();
    let cmd_shim = cli_bin.join("old.cmd");
    std::fs::write(&cmd_shim, CMD_SHIM.content(Path::new("/gone"))).unwrap();
    let stale = cli_bin.join("stale");
    std::fs::write(&stale, SH_SHIM.content(Path::new("/gone"))).unwrap();
    let sub_dir = cli_bin.join("sub");
    std::fs::create_dir_all(&sub_dir).unwrap();

    let exe = fake_exe(tools.path(), "t");
    let entries = [entry(TOOL, &exe, true), entry("binary-tool", &exe, true)];
    sync_dir(&cli_bin, &entries, &SH_SHIM).unwrap();
    assert_eq!(std::fs::read_to_string(&user_file).unwrap(), USER_SCRIPT);
    assert_eq!(std::fs::read(&binary).unwrap(), USER_BINARY);
    assert!(marker_only.exists() && cmd_shim.exists() && sub_dir.is_dir());
    assert!(!stale.exists(), "our stale shim is removed");
}

/// 同名位置上是个目录：不是我们的，不动它，其他条目照常写。
#[test]
fn a_directory_with_the_same_name_is_left_alone() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let taken = cli_bin.join(TOOL);
    std::fs::create_dir_all(&taken).unwrap();
    let exe = fake_exe(tools.path(), "t");
    let entries = [entry(TOOL, &exe, true), entry("other-tool", &exe, true)];
    sync_dir(&cli_bin, &entries, &SH_SHIM).unwrap();
    assert!(taken.is_dir());
    assert!(cli_bin.join("other-tool").is_file());
}

/// 文件名区分大小写：只差大小写的两个名字各有各的 shim（cmd 格式里只取第一条）；登记名只改了大小写时，
/// 旧文件不会被新文件盖掉，要按逐字比较清掉。
#[test]
fn file_names_are_case_sensitive() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let exe = fake_exe(tools.path(), "t");
    sync_dir(&cli_bin, &[entry("Tool", &exe, true)], &SH_SHIM).unwrap();
    sync_dir(&cli_bin, &[entry("tool", &exe, true)], &SH_SHIM).unwrap();
    let names: Vec<String> = std::fs::read_dir(&cli_bin)
        .unwrap()
        .map(|item| item.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["tool"]);
    let both = [entry("Tool", &exe, true), entry("tool", &exe, true)];
    assert_eq!(plan(&both, &cli_bin, &SH_SHIM).len(), 2);
    assert_eq!(plan(&both, &cli_bin, &CMD_SHIM).len(), 1);
}

/// 目标路径里有换行就不生成（会拆行）；有引号、空格、`$` 的照常生成。
#[test]
fn control_characters_in_the_target_get_no_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let exe = fake_exe(tools.path(), "t");
    let mut broken = entry("broken", &exe, true);
    broken.path = Some(format!("{}\nrm", exe.display()));
    let mut quoted = entry("quoted", &exe, true);
    quoted.path = Some(format!("{}\"$x", exe.display()));
    let entries = [broken, quoted];
    let wanted = plan(&entries, &cli_bin, &SH_SHIM);
    let names: Vec<&str> = wanted.keys().map(String::as_str).collect();
    assert_eq!(names, ["quoted"]);
    // 带引号的那条在 cmd 格式下也不生成：引号会提前结束 `@"<路径>"`。
    assert!(plan(&entries, &cli_bin, &CMD_SHIM).is_empty());
}

#[cfg(unix)]
#[test]
fn shim_is_executable_and_passes_arguments_and_exit_code() {
    use std::os::unix::fs::PermissionsExt;
    const MODE_MASK: u32 = 0o777;
    const SCRIPT_MODE: u32 = 0o755;
    const SCRIPT: &str = "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done\nexit 7\n";
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    // 目标路径带空格和单引号。
    let dir = tools.path().join("it's a dir");
    std::fs::create_dir_all(&dir).unwrap();
    let target = dir.join("echo-args");
    std::fs::write(&target, SCRIPT).unwrap();
    std::fs::set_permissions(&target, std::fs::Permissions::from_mode(SCRIPT_MODE)).unwrap();
    let cli_bin = cli_bin_dir(user.path());
    sync_dir(&cli_bin, &[entry(TOOL, &target, true)], &SH_SHIM).unwrap();
    let shim = shim_path(user.path(), TOOL, &SH_SHIM);
    let mode = std::fs::metadata(&shim).unwrap().permissions().mode();
    assert_eq!(mode & MODE_MASK, SCRIPT_MODE);

    let args = ["a b", "a&b", "$HOME", "50%", "it's", "q\"q", "*", ""];
    let out = std::process::Command::new(&shim)
        .args(args)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(7), "exit code passes through");
    let text = String::from_utf8_lossy(&out.stdout);
    let lines: Vec<&str> = text.split('\n').take(args.len()).collect();
    assert_eq!(lines, args);
}
