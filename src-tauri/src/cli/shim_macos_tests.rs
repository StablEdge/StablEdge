//! macOS 的 cli-bin shim（mac 分支）：POSIX 内容与转义、0755、按名字经 bash / zsh 真跑、只清理带标记的文件、
//! 不生成 shim 或 shim 没写成时 invocation 退回绝对路径。对应 domode `shim_tests.rs` / `filter_tests.rs`
//! 里在 mac 上 ignore 的 Windows 用例。只在 tempdir 里操作，真跑只用系统自带的 /bin/sh、/bin/bash、/bin/zsh。

use super::filter::invocation;
use super::service;
use super::service_tests::Recorder;
use super::shim::{content, eligible, plan, shim_path, sync_dir, SHIM_MARKER};
use super::shim_macos::{path_invocation, shell_quote, SHIM_MODE};
use super::store;
use super::types::{CliToolEntry, CliToolStatus};
use crate::cli::exe_name::resolve_executable_on_disk;
use crate::runtime_bin::{build_agent_shell_path_with, cli_bin_dir};
use std::ffi::OsStr;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const TOOL: &str = "se-shim-tool";
/// 系统自带命令所在目录：真跑时作为「系统 PATH」接在应用目录之后。
const SYSTEM_PATH: &str = "/usr/bin:/bin";
/// 目录名里带 shell 特殊字符：单引号、双引号、`$`、反引号、反斜杠、空格。
const WEIRD_DIR: &str = "we'ird \"dir\" $HOME `x` back\\slash";
/// 假目标：逐行回显收到的参数，并以 7 退出。
const ECHO_SCRIPT: &str = "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done\nexit 7\n";
const ECHO_EXIT_CODE: i32 = 7;
const PERMISSION_BITS: u32 = 0o777;
const READ_ONLY_DIR_MODE: u32 = 0o555;
const WRITABLE_DIR_MODE: u32 = 0o755;

fn entry(name: &str, path: &Path, enabled: bool) -> CliToolEntry {
    CliToolEntry {
        path: Some(path.display().to_string()),
        enabled,
        status: CliToolStatus::Installed,
        ..service::blank_for_tests(name)
    }
}

/// 带空格目录下的假可执行文件（只当 shim 目标，不运行）。
fn fake_exe(dir: &Path, file: &str) -> PathBuf {
    let spaced = dir.join("Program Files").join("se tool");
    std::fs::create_dir_all(&spaced).unwrap();
    let exe = spaced.join(file);
    std::fs::write(&exe, b"x").unwrap();
    exe
}

/// 能真跑的回显脚本，放在带特殊字符的目录里。
fn echo_target(dir: &Path) -> PathBuf {
    let weird = dir.join(WEIRD_DIR);
    std::fs::create_dir_all(&weird).unwrap();
    let script = weird.join("echo-args");
    std::fs::write(&script, ECHO_SCRIPT).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(SHIM_MODE)).unwrap();
    script
}

fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & PERMISSION_BITS
}

/// Agent PATH（不含 npm-global，系统部分只有 /usr/bin:/bin）。
fn agent_path(user_root: &Path) -> std::ffi::OsString {
    let res = tempdir().unwrap();
    build_agent_shell_path_with(res.path(), user_root, Some(OsStr::new(SYSTEM_PATH)), false)
}

/// 在 Agent PATH 下用指定 shell 跑一行命令，返回（退出码, stdout）。
fn run_shell(shell: &str, flags: &[&str], line: &str, path: &OsStr) -> (Option<i32>, String) {
    let out = std::process::Command::new(shell)
        .args(flags)
        .arg(line)
        .env_clear()
        .env("PATH", path)
        .output()
        .unwrap();
    (
        out.status.code(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
    )
}

#[test]
fn mac_content_is_shebang_marker_and_exec() {
    let body = content(Path::new("/Applications/My Tool.app/Contents/bin/tool"));
    assert_eq!(
        body,
        format!(
            "#!/bin/sh\n{SHIM_MARKER}\nexec '/Applications/My Tool.app/Contents/bin/tool' \"$@\"\n"
        )
    );
    assert!(!body.contains('\r'), "LF only");
}

#[test]
fn mac_content_single_quotes_shell_special_characters() {
    let body = content(Path::new("/opt/a'b \"c\" $HOME `id` d\\e/tool"));
    assert_eq!(
        body,
        format!(
            "#!/bin/sh\n{SHIM_MARKER}\nexec '/opt/a'\\''b \"c\" $HOME `id` d\\e/tool' \"$@\"\n"
        )
    );
    assert_eq!(shell_quote("/usr/local/bin/jq"), "/usr/local/bin/jq");
    assert_eq!(shell_quote("/opt/My Tools/x"), "'/opt/My Tools/x'");
    assert_eq!(shell_quote("/opt/it's"), "'/opt/it'\\''s'");
    assert_eq!(shell_quote(""), "''");
    assert_eq!(shell_quote("/opt/=x"), "'/opt/=x'");
}

/// 引号、`$` 不再挡掉 shim（Windows 上 `"` 会挡）；换行、NUL 仍然挡。
#[test]
fn mac_quotes_in_the_target_are_allowed_but_newlines_are_not() {
    let quoted = entry(TOOL, Path::new("/opt/a\"b/$x/tool"), true);
    assert!(eligible(&quoted));
    let newline = entry(TOOL, Path::new("/opt/a\nb/tool"), true);
    assert!(!eligible(&newline));
}

#[test]
fn mac_sync_writes_an_executable_shim_without_extension() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "tool-bin");
    let cli_bin = cli_bin_dir(user.path());
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    assert_eq!(shim, cli_bin.join(TOOL), "no extension on macOS");
    assert_eq!(std::fs::read_to_string(&shim).unwrap(), content(&exe));
    assert_eq!(mode_of(&shim), SHIM_MODE);
    assert!(!cli_bin.join(format!("{TOOL}.cmd")).exists());
    let path = agent_path(user.path());
    let found = resolve_executable_on_disk(TOOL, path.to_str(), None);
    assert_eq!(found, Some(shim.clone()));
    let leftovers: Vec<_> = std::fs::read_dir(&cli_bin).unwrap().collect();
    assert_eq!(leftovers.len(), 1, "no temp file left behind");

    sync_dir(&cli_bin, &[entry(TOOL, &exe, false)]).unwrap();
    assert!(!shim.exists(), "disabled CLI keeps no shim");
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    sync_dir(&cli_bin, &[]).unwrap();
    assert!(!shim.exists(), "removed CLI keeps no shim");
}

/// 内容没变、但可执行位丢了（用户 chmod、拷贝）：同步时补回来。
#[test]
fn mac_sync_restores_a_lost_executable_bit() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "tool-bin");
    let cli_bin = cli_bin_dir(user.path());
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o644)).unwrap();
    sync_dir(&cli_bin, &[entry(TOOL, &exe, true)]).unwrap();
    assert_eq!(mode_of(&shim), SHIM_MODE);
    assert_eq!(std::fs::read_to_string(&shim).unwrap(), content(&exe));
}

#[test]
fn mac_redetected_path_rewrites_the_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let old = fake_exe(tools.path(), "old");
    let new = fake_exe(tools.path(), "new");
    sync_dir(&cli_bin, &[entry(TOOL, &old, true)]).unwrap();
    sync_dir(&cli_bin, &[entry(TOOL, &new, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    assert_eq!(std::fs::read_to_string(&shim).unwrap(), content(&new));
    assert_eq!(mode_of(&shim), SHIM_MODE);
}

/// 只删、只覆盖我们的 shim：用户脚本、二进制、只有标记行的文本、符号链接、子目录、写入中的临时文件都不动；
/// 过期的 mac shim 与 0.4.6 在 mac 上留下的 `.cmd` shim 被清掉。
#[test]
fn mac_only_marked_shims_are_touched() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    std::fs::create_dir_all(&cli_bin).unwrap();
    let write = |file: &str, body: &[u8]| {
        let path = cli_bin.join(file);
        std::fs::write(&path, body).unwrap();
        path
    };
    let user_script = write(TOOL, b"#!/bin/sh\necho mine\n");
    let user_binary = write("bin-tool", &[0xcf, 0xfa, 0xed, 0xfe, 0xff, 0x00, 0x80]);
    let marker_only = write("notes", SHIM_MARKER.as_bytes());
    let marker_late = write(
        "late",
        format!("#!/bin/sh\necho hi\n{SHIM_MARKER}\n").as_bytes(),
    );
    let legacy_text = write("legacy.txt", b"@rem stabledge-cli-shim\r\n");
    let stale = write("stale", content(Path::new("/gone/tool")).as_bytes());
    let legacy_cmd = write(
        "jq.cmd",
        b"@rem stabledge-cli-shim\r\n@setlocal DisableDelayedExpansion\r\n@\"/usr/bin/jq\" %*\r\n",
    );
    let tmp = write(
        ".x.1-0.stabledge-tmp",
        content(Path::new("/gone/x")).as_bytes(),
    );
    let elsewhere = tools.path().join("shim-elsewhere");
    std::fs::write(&elsewhere, content(Path::new("/gone/y"))).unwrap();
    let link = cli_bin.join("linked");
    std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
    let subdir = cli_bin.join("subdir");
    std::fs::create_dir_all(&subdir).unwrap();

    let exe = fake_exe(tools.path(), "t");
    let bin_target = fake_exe(tools.path(), "b");
    sync_dir(
        &cli_bin,
        &[
            entry(TOOL, &exe, true),
            entry("bin-tool", &bin_target, true),
        ],
    )
    .unwrap();
    assert_eq!(
        std::fs::read(&user_script).unwrap(),
        b"#!/bin/sh\necho mine\n",
        "a user file with the shim's name is never overwritten"
    );
    assert_eq!(
        std::fs::read(&user_binary).unwrap(),
        [0xcf, 0xfa, 0xed, 0xfe, 0xff, 0x00, 0x80],
        "a non-UTF-8 user binary is never overwritten"
    );
    for kept in [
        &marker_only,
        &marker_late,
        &legacy_text,
        &tmp,
        &elsewhere,
        &subdir,
    ] {
        assert!(kept.exists(), "{}", kept.display());
    }
    assert!(
        std::fs::symlink_metadata(&link).is_ok(),
        "symlinks are left alone"
    );
    assert!(!stale.exists(), "our stale shim is removed");
    assert!(
        !legacy_cmd.exists(),
        "the 0.4.6 .cmd shim left on macOS is removed"
    );
}

#[test]
fn mac_names_differing_only_in_case_share_one_shim() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let (a, b) = (fake_exe(tools.path(), "a"), fake_exe(tools.path(), "b"));
    let wanted = plan(
        &[entry("Tool", &a, true), entry("tool", &b, true)],
        &cli_bin,
    );
    assert_eq!(wanted.len(), 1);
    let (file_name, body) = wanted.values().next().unwrap();
    assert_eq!((file_name.as_str(), body.clone()), ("Tool", content(&a)));
}

/// 与 domode `ineligible_entries_get_no_shim` 同一组条目：都不生成 shim；有绝对路径的退回绝对路径。
#[test]
fn mac_ineligible_entries_get_no_shim_and_fall_back_to_the_path() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let cli_bin = cli_bin_dir(user.path());
    let exe = fake_exe(tools.path(), "x");
    let mut broken = entry("broken", &exe, true);
    broken.status = CliToolStatus::Error;
    let mut relative = entry("relative", &exe, true);
    relative.path = Some("tools/x".to_owned());
    let mut npx = entry("say", &exe, true);
    npx.npx_spec = Some("cowsay@1.6.0".to_owned());
    npx.status = CliToolStatus::OnDemand;
    let inside = entry("loop", &cli_bin.join("loop"), true);
    let entries = [
        broken,
        relative,
        npx,
        inside,
        entry("off", &exe, false),
        entry("git", &exe, true),
        entry("con", &exe, true),
        entry("bad name", &exe, true),
    ];
    assert!(plan(&entries, &cli_bin).is_empty());
    sync_dir(&cli_bin, &entries).unwrap();
    assert!(
        !cli_bin.exists(),
        "nothing to write, cli-bin is not even created"
    );
    let quoted = shell_quote(&exe.display().to_string());
    assert!(quoted.starts_with('\''), "path has spaces, so it is quoted");
    assert!(!eligible(&entries[5]));
    assert_eq!(
        invocation(&entries[5]),
        quoted,
        "git is not pointed at the bundled git"
    );
    assert_eq!(invocation(&entries[7]), quoted);
    assert_eq!(
        invocation(&entries[1]),
        "x",
        "relative path keeps the file name"
    );
    assert_eq!(
        invocation(&entries[2]),
        "npx --yes --ignore-scripts cowsay@1.6.0"
    );
    assert_eq!(path_invocation(&entries[2]), None);
}

/// 对应 domode `invocation_is_shim_name_file_name_name_or_npx`。
#[test]
fn mac_invocation_is_shim_name_absolute_path_name_or_npx() {
    let mut plain = entry("lark", Path::new("/tools/lark-cli"), true);
    assert_eq!(invocation(&plain), "lark");
    let git = entry("git", Path::new("/tools/git"), true);
    assert_eq!(invocation(&git), "/tools/git");
    let spaced = entry("git", Path::new("/Applications/My Tools/git"), true);
    assert_eq!(invocation(&spaced), "'/Applications/My Tools/git'");
    plain.path = None;
    assert_eq!(invocation(&plain), "lark");
}

/// 对应 domode `command_and_index_paths_agree_on_the_same_registry`：两条路径同一份名单、同一个 invocation。
#[test]
fn mac_command_and_index_paths_agree_on_the_same_registry() {
    let dir = tempdir().unwrap();
    let mut npx = entry("say", Path::new("/node/npx"), true);
    npx.npx_spec = Some("cowsay@1.6.0".to_owned());
    npx.status = CliToolStatus::OnDemand;
    let mut entries = vec![
        entry("gh", Path::new("/usr/bin/gh"), true),
        entry("git", Path::new("/usr/bin/git"), true),
        entry("off", Path::new("/usr/bin/off"), false),
        npx,
    ];
    store::save(dir.path(), &mut entries).unwrap();
    let from_command = service::list_available(dir.path()).unwrap();
    let from_index = service::index(dir.path()).unwrap();
    let expected = [
        "gh",
        "/usr/bin/git",
        "npx --yes --ignore-scripts cowsay@1.6.0",
    ];
    let commands: Vec<&str> = from_command.iter().map(|t| t.invocation.as_str()).collect();
    let indexed: Vec<&str> = from_index
        .tools
        .iter()
        .map(|t| t.invocation.as_str())
        .collect();
    assert_eq!(commands, expected);
    assert_eq!(indexed, expected);
    assert!(shim_path(dir.path(), "gh").is_file());
}

/// 该有 shim、但 cli-bin 里同名的是用户文件：不覆盖，索引改给绝对路径；用户文件移走后恢复按名调用。
#[test]
fn mac_index_falls_back_to_the_path_when_a_user_file_takes_the_name() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "svc");
    store::save(user.path(), &mut [entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    std::fs::create_dir_all(cli_bin_dir(user.path())).unwrap();
    std::fs::write(&shim, b"#!/bin/sh\necho mine\n").unwrap();
    let index = service::index(user.path()).unwrap();
    assert_eq!(
        index.tools[0].invocation,
        shell_quote(&exe.display().to_string())
    );
    assert_eq!(std::fs::read(&shim).unwrap(), b"#!/bin/sh\necho mine\n");

    std::fs::remove_file(&shim).unwrap();
    let index = service::index(user.path()).unwrap();
    assert_eq!(index.tools[0].invocation, TOOL);
    assert_eq!(mode_of(&shim), SHIM_MODE);
}

/// cli-bin 写不进去（同步失败）：索引退回绝对路径，不给一个必然找不到的名字。以 root 跑时权限不生效，跳过。
#[test]
fn mac_index_falls_back_to_the_path_when_the_shim_cannot_be_written() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "svc");
    store::save(user.path(), &mut [entry(TOOL, &exe, true)]).unwrap();
    let cli_bin = cli_bin_dir(user.path());
    std::fs::create_dir_all(&cli_bin).unwrap();
    std::fs::set_permissions(
        &cli_bin,
        std::fs::Permissions::from_mode(READ_ONLY_DIR_MODE),
    )
    .unwrap();
    let probe = cli_bin.join("probe");
    if std::fs::write(&probe, b"x").is_ok() {
        std::fs::set_permissions(&cli_bin, std::fs::Permissions::from_mode(WRITABLE_DIR_MODE))
            .unwrap();
        eprintln!("running as root, permission check skipped");
        return;
    }
    let index = service::index(user.path());
    std::fs::set_permissions(&cli_bin, std::fs::Permissions::from_mode(WRITABLE_DIR_MODE)).unwrap();
    let index = index.unwrap();
    assert!(!shim_path(user.path(), TOOL).exists());
    assert_eq!(
        index.tools[0].invocation,
        shell_quote(&exe.display().to_string())
    );
}

/// 服务层：读索引时补齐 shim（可执行），停用（写盘）后立即删除。
#[tokio::test]
async fn mac_index_and_writes_keep_shims_in_sync() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let exe = fake_exe(tools.path(), "svc");
    store::save(user.path(), &mut [entry(TOOL, &exe, true)]).unwrap();
    let shim = shim_path(user.path(), TOOL);
    let index = service::index(user.path()).unwrap();
    assert_eq!(mode_of(&shim), SHIM_MODE);
    assert_eq!(index.tools[0].invocation, TOOL);
    let rec = Recorder::default();
    service::set_enabled(user.path(), TOOL, false, &rec.notify())
        .await
        .unwrap();
    assert!(!shim.exists());
}

/// 真跑：Agent 的 bash（oneshot `bash -c`、常驻会话同为 bash）与用户默认的 zsh 都能按名字调用，
/// 参数里的空格、引号、`$`、`|`、`;`、`*`、反斜杠、空串原样到达目标，退出码透传；绝对路径退回写法同样可用。
#[test]
fn mac_real_shells_call_the_shim_by_name() {
    let (user, tools) = (tempdir().unwrap(), tempdir().unwrap());
    let target = echo_target(tools.path());
    sync_dir(&cli_bin_dir(user.path()), &[entry(TOOL, &target, true)]).unwrap();
    let path = agent_path(user.path());
    let args = [
        "a b",
        "$HOME",
        "x|y",
        "semi;colon",
        "*",
        "q\"q",
        "it's",
        "tail\\",
        "",
    ];
    let quoted: Vec<String> = args.iter().map(|arg| shell_quote(arg)).collect();
    let expected: String = args.iter().map(|arg| format!("{arg}\n")).collect();
    let by_name = format!("{TOOL} {}", quoted.join(" "));
    let by_path = format!(
        "{} {}",
        path_invocation(&entry("git", &target, true)).unwrap(),
        quoted.join(" ")
    );
    for (shell, flags) in [("/bin/bash", &["-c"][..]), ("/bin/zsh", &["-f", "-c"][..])] {
        for line in [&by_name, &by_path] {
            let (code, stdout) = run_shell(shell, flags, line, &path);
            assert_eq!(code, Some(ECHO_EXIT_CODE), "{shell}: {line}");
            assert_eq!(stdout, expected, "{shell}: {line}");
        }
    }
}
