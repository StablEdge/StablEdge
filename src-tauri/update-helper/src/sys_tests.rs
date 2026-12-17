//! 真实实现的测试。不需要管理员身份；起的子进程只有 `/usr/bin/env`、`/bin/sh`、`/bin/pwd`
//! 这几个各发行版都有的小程序，不碰包管理器。

use std::os::unix::fs::MetadataExt;

use super::*;
use crate::constants::{CHILD_DEBIAN_FRONTEND, DIR_MODE, ENV_DEBIAN_FRONTEND};
use crate::test_support::{serial_with_child_spawns, TempDir};

const ENV_PROGRAM: &str = "/usr/bin/env";
const SHELL_PROGRAM: &str = "/bin/sh";
const PWD_PROGRAM: &str = "/bin/pwd";
/// 权限里只看这九位。
const PERMISSION_BITS: u32 = 0o777;
const EXECUTABLE_MODE: u32 = 0o755;

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn sorted_lines(bytes: &[u8]) -> Vec<String> {
    let mut lines: Vec<String> = String::from_utf8_lossy(bytes)
        .lines()
        .map(str::to_owned)
        .collect();
    lines.sort();
    lines
}

#[test]
fn production_layout_uses_the_fixed_paths() {
    let layout = Layout::production();
    assert_eq!(layout.admin_cache_dir, Path::new("/var/cache/stabledge"));
    assert_eq!(
        layout.admin_update_dir,
        Path::new("/var/cache/stabledge/update")
    );
    assert_eq!(
        layout.lock_file,
        Path::new("/run/stabledge-update-helper.lock")
    );
    assert_eq!(layout.install_root_dir, Path::new("/usr"));
    assert_eq!(layout.admin_uid, 0);
    assert!(layout.admin_update_dir.starts_with(&layout.admin_cache_dir));
}

#[test]
fn query_child_gets_a_fresh_environment_and_root_cwd() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    // 父进程里放一个变量，子进程不应该看到它。
    let output = Command::new(ENV_PROGRAM)
        .env("STABLEDGE_HELPER_TEST_LEAK", "1")
        .output()
        .expect("起不来 env");
    assert!(String::from_utf8_lossy(&output.stdout).contains("STABLEDGE_HELPER_TEST_LEAK"));

    let seen = RealSystem
        .query(ENV_PROGRAM, &[], scratch.path())
        .expect("查询应当跑得起来");
    assert_eq!(seen.exit, Some(0));
    assert_eq!(
        sorted_lines(&seen.stdout),
        vec![
            format!("{ENV_LANG}={CHILD_LANG}"),
            format!("{ENV_PATH}={CHILD_PATH}"),
        ]
    );

    let cwd = RealSystem
        .query(PWD_PROGRAM, &[], scratch.path())
        .expect("查询应当跑得起来");
    assert_eq!(cwd.stdout, format!("{CHILD_CWD}\n").into_bytes());
}

#[test]
fn query_reports_the_exit_code_and_only_stdout() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    let output = RealSystem
        .query(
            SHELL_PROGRAM,
            &os(&["-c", "echo to-stdout; echo to-stderr >&2; exit 3"]),
            scratch.path(),
        )
        .expect("查询应当跑得起来");
    assert_eq!(output.exit, Some(3));
    assert_eq!(output.stdout, b"to-stdout\n");
}

#[test]
fn query_of_a_missing_program_is_none() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    let missing = scratch.path().join("no-such-program");
    let missing = missing.to_str().expect("临时目录的路径应当是 UTF-8");
    assert_eq!(RealSystem.query(missing, &[], scratch.path()), None);
}

#[test]
fn second_query_does_not_see_the_first_ones_output() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    let long = RealSystem
        .query(
            SHELL_PROGRAM,
            &os(&["-c", "echo a-long-first-line"]),
            scratch.path(),
        )
        .expect("查询应当跑得起来");
    assert_eq!(long.stdout, b"a-long-first-line\n");
    let short = RealSystem
        .query(SHELL_PROGRAM, &os(&["-c", "echo b"]), scratch.path())
        .expect("查询应当跑得起来");
    assert_eq!(short.stdout, b"b\n");
}

#[test]
fn install_child_logs_both_streams_and_gets_the_extra_environment() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    let log = scratch.path().join("install.log");
    let ok = RealSystem.install(
        SHELL_PROGRAM,
        &os(&["-c", "echo out; echo err >&2; env"]),
        &[(ENV_DEBIAN_FRONTEND, CHILD_DEBIAN_FRONTEND)],
        &log,
    );
    assert!(ok);
    let lines = sorted_lines(&std::fs::read(&log).expect("读不了日志"));
    assert!(lines.contains(&"out".to_owned()));
    assert!(lines.contains(&"err".to_owned()));
    assert!(lines.contains(&format!("{ENV_DEBIAN_FRONTEND}={CHILD_DEBIAN_FRONTEND}")));
    assert!(lines.contains(&format!("{ENV_PATH}={CHILD_PATH}")));
    let meta = std::fs::metadata(&log).expect("查不了日志");
    assert_eq!(meta.permissions().mode() & PERMISSION_BITS, FILE_MODE);
}

#[test]
fn install_reports_failure_for_nonzero_exit_missing_program_and_existing_log() {
    let _serial = serial_with_child_spawns();
    let scratch = TempDir::new();
    let failing_log = scratch.path().join("a.log");
    assert!(!RealSystem.install(SHELL_PROGRAM, &os(&["-c", "exit 1"]), &[], &failing_log));

    let missing = scratch.path().join("no-such-program");
    let missing = missing.to_str().expect("临时目录的路径应当是 UTF-8");
    assert!(!RealSystem.install(missing, &[], &[], &scratch.path().join("b.log")));

    // 日志文件必须是新建的：已经有同名的东西就不装。
    let marker = scratch.path().join("ran");
    let script = format!("touch {}", marker.display());
    let args = os(&["-c", script.as_str()]);
    assert!(!RealSystem.install(SHELL_PROGRAM, &args, &[], &failing_log));
    assert!(!marker.exists());
}

#[test]
fn free_bytes_is_known_for_a_real_directory_only() {
    let dir = TempDir::new();
    assert!(RealSystem.free_bytes(dir.path()).is_some());
    assert_eq!(RealSystem.free_bytes(&dir.path().join("missing")), None);
}

#[test]
fn lock_probe_reports_free_for_missing_and_unlocked_files() {
    let dir = TempDir::new();
    let lock = dir.path().join("lock-frontend");
    assert!(!RealSystem.lock_is_held(&lock));
    std::fs::write(&lock, b"").expect("建不了文件");
    assert!(!RealSystem.lock_is_held(&lock));
    // 「别的进程锁着」要另起一个进程才测得出（同一个进程看不到自己的锁），放在容器试验里。
}

#[test]
fn program_exists_needs_an_executable_regular_file() {
    let dir = TempDir::new();
    let file = dir.path().join("tool");
    let file_text = file.to_str().expect("临时目录的路径应当是 UTF-8");
    assert!(!RealSystem.program_exists(file_text));
    std::fs::write(&file, b"").expect("建不了文件");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(FILE_MODE))
        .expect("改不了权限");
    assert!(!RealSystem.program_exists(file_text));
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(EXECUTABLE_MODE))
        .expect("改不了权限");
    assert!(RealSystem.program_exists(file_text));
    // 目录有可执行位，但不是程序。
    let dir_text = dir.path().to_str().expect("临时目录的路径应当是 UTF-8");
    assert!(!RealSystem.program_exists(dir_text));
}

#[test]
fn run_lock_is_exclusive_until_dropped() {
    let _serial = serial_with_child_spawns();
    let dir = TempDir::new();
    let path = dir.path().join("helper.lock");
    let first = take_run_lock(&path).expect("第一次应当取得到");
    assert_eq!(take_run_lock(&path).err(), Some(RunLockError::Busy));
    drop(first);
    let again = take_run_lock(&path).expect("放开以后应当取得到");
    drop(again);
    // 锁文件留着不删。
    let meta = std::fs::metadata(&path).expect("锁文件应当还在");
    assert_eq!(meta.permissions().mode() & PERMISSION_BITS, FILE_MODE);
}

#[test]
fn run_lock_is_unavailable_when_the_file_cannot_be_created() {
    let dir = TempDir::new();
    let path = dir.path().join("missing").join("helper.lock");
    assert_eq!(take_run_lock(&path).err(), Some(RunLockError::Unavailable));
}

#[test]
fn run_lock_refuses_a_symlink() {
    let dir = TempDir::new();
    let target = dir.path().join("elsewhere");
    std::fs::write(&target, b"").expect("建不了文件");
    let link = dir.path().join("helper.lock");
    std::os::unix::fs::symlink(&target, &link).expect("建不了符号链接");
    assert_eq!(take_run_lock(&link).err(), Some(RunLockError::Unavailable));
}

#[test]
fn private_dirs_are_distinct_owner_only_and_inside_the_parent() {
    let parent = TempDir::new();
    let first = make_private_dir(parent.path()).expect("应当建得出");
    let second = make_private_dir(parent.path()).expect("应当建得出");
    assert_ne!(first, second);
    for dir in [&first, &second] {
        assert_eq!(dir.parent(), Some(parent.path()));
        let meta = std::fs::symlink_metadata(dir).expect("查不了刚建的目录");
        assert!(meta.file_type().is_dir());
        assert_eq!(meta.permissions().mode() & PERMISSION_BITS, DIR_MODE);
        assert_eq!(meta.uid(), crate::identity::effective_uid());
    }
    assert_eq!(make_private_dir(&parent.path().join("missing")), None);
}
