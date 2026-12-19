//! 长驻 Worker：传给启动器的参数怎么拼（纯函数）。目录检查的用例在
//! `linux_worker_roots_tests.rs`，经假启动器起进程的在 `linux_worker_spawn_tests.rs`。

use std::path::{Path, PathBuf};

use super::super::linux_args::SystemRoots;
use super::super::linux_worker_roots::check_roots;
use super::{build_worker_args, WorkerCommand, WorkerRoots};

const TEST_MEMORY_BYTES: u64 = 64 * 1024 * 1024;
/// 只进整组上限（`linux_cgroup.rs`），不出现在启动器的参数里。
const TEST_CPU_PERCENT: u32 = 50;
/// 宿主给 Worker 建的临时目录（这里只拼参数，目录不存在）。
const TEMP_DIR: &str = "/var/app/sandbox-tmp/worker-0123456789ab";

pub(in crate::security::sandbox) fn system() -> SystemRoots {
    SystemRoots {
        executable: vec![PathBuf::from("/usr"), PathBuf::from("/bin")],
        readonly: vec![PathBuf::from("/etc")],
    }
}

pub(in crate::security::sandbox) fn roots(
    package: &str,
    runtime: Option<&str>,
    data: Option<&str>,
) -> WorkerRoots {
    WorkerRoots {
        package_root: PathBuf::from(package),
        runtime_dir: runtime.map(PathBuf::from),
        data_dir: data.map(PathBuf::from),
    }
}

pub(in crate::security::sandbox) fn command(program: &str) -> WorkerCommand {
    WorkerCommand {
        program: PathBuf::from(program),
        args: vec!["first".into(), "second arg".into()],
        env: vec![
            ("WORKER_TOKEN".into(), "token-value".into()),
            ("WORKER_ID".into(), "id-value".into()),
        ],
        memory_bytes: TEST_MEMORY_BYTES,
        cpu_percent: Some(TEST_CPU_PERCENT),
    }
}

fn text(args: &[std::ffi::OsString]) -> Vec<String> {
    args.iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn arguments_are_exactly_these_in_this_order() {
    let roots = roots("/pkg/demo", Some("/opt/rt/bin"), Some("/var/data/demo"));
    let runtime_root = check_roots(&roots, &system(), &[]).expect("roots ok");
    let shm_dir = format!("{TEMP_DIR}/.dev-shm");
    let args = build_worker_args(
        &roots,
        runtime_root.as_deref(),
        Path::new(TEMP_DIR),
        &command("/opt/rt/bin/python3"),
        &system(),
    );
    assert_eq!(
        text(&args),
        [
            "run",
            "--ro",
            "/etc",
            "--rx",
            "/usr",
            "--rx",
            "/bin",
            "--rx",
            "/pkg/demo",
            "--rx",
            "/opt/rt",
            "--rw",
            "/var/data/demo",
            "--rw",
            TEMP_DIR,
            "--net",
            "deny",
            "--rlimit-data",
            "67108864",
            "--cwd",
            "/pkg/demo",
            "--shm-dir",
            shm_dir.as_str(),
            "--env-pass",
            "WORKER_TOKEN",
            "--env-pass",
            "WORKER_ID",
            "--",
            "/opt/rt/bin/python3",
            "first",
            "second arg",
        ]
    );
}

#[test]
fn worker_gets_no_cpu_time_limit_a_shm_dir_inside_its_temp_and_two_writable_directories() {
    let roots = roots("/pkg/demo", Some("/opt/rt/bin"), Some("/var/data/demo"));
    let args = text(&build_worker_args(
        &roots,
        Some(Path::new("/opt/rt")),
        Path::new(TEMP_DIR),
        &command("/opt/rt/bin/python3"),
        &system(),
    ));
    assert!(!args.iter().any(|arg| arg == "--rlimit-cpu"));
    let shm = args
        .windows(2)
        .filter(|pair| pair[0] == "--shm-dir")
        .map(|pair| pair[1].as_str())
        .collect::<Vec<_>>();
    assert_eq!(shm, [format!("{TEMP_DIR}/.dev-shm").as_str()]);
    let writable = args
        .windows(2)
        .filter(|pair| pair[0] == "--rw")
        .map(|pair| pair[1].as_str())
        .collect::<Vec<_>>();
    assert_eq!(writable, ["/var/data/demo", TEMP_DIR], "只有这两处可写");
}

/// 没声明数据目录的 Worker，可写的只有临时目录。
#[test]
fn executable_entry_without_runtime_or_data_binds_its_package_and_the_temp_directory() {
    let roots = roots("/pkg/demo", None, None);
    let runtime_root = check_roots(&roots, &system(), &[]).expect("roots ok");
    assert_eq!(runtime_root, None);
    let args = text(&build_worker_args(
        &roots,
        None,
        Path::new(TEMP_DIR),
        &command("/pkg/demo/worker"),
        &system(),
    ));
    let bound = args
        .windows(2)
        .filter(|pair| pair[0] == "--rx" || pair[0] == "--rw" || pair[0] == "--ro")
        .map(|pair| (pair[0].as_str(), pair[1].as_str()))
        .collect::<Vec<_>>();
    let expected = [
        ("--ro", "/etc"),
        ("--rx", "/usr"),
        ("--rx", "/bin"),
        ("--rx", "/pkg/demo"),
        ("--rw", TEMP_DIR),
    ];
    assert_eq!(bound, expected);
}
