//! Linux 沙箱后端测试用的假启动器：一个 shell 脚本，按第一个参数分到 `probe` 或 `run`
//! 两段，各段的行为由测试给。它记下收到的参数和环境，测试据此断言宿主传了什么。
//!
//! 假启动器只验证宿主这一侧的行为（传什么参数、怎么读结果、怎么结束）。真启动器的行为由
//! `src-tauri/sandbox-launcher/` 自己的测试管。
//!
//! 插件 Worker 的测试（`plugin/process/linux_test_support.rs` 起的那几个文件）也用假启动器，所以它和认进程的那个函数对
//! 整个 crate 可见。

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use tempfile::TempDir;

use super::linux_probe::REQUIRED_LAUNCHER_PROTO;
use super::{NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy};

const PROC_DIR: &str = "/proc";

/// 宿主上有没有命令行带这个标记的进程。沙箱里的进程在宿主的 `/proc` 里看得到。
pub(crate) fn any_process_has(marker: &str) -> bool {
    let Ok(entries) = fs::read_dir(PROC_DIR) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let is_pid = entry
            .file_name()
            .to_string_lossy()
            .bytes()
            .all(|byte| byte.is_ascii_digit());
        is_pid
            && fs::read(entry.path().join("cmdline"))
                .map(|cmdline| String::from_utf8_lossy(&cmdline).contains(marker))
                .unwrap_or(false)
    })
}

const SCRIPT_NAME: &str = "fake-launcher";
const SCRIPT_MODE: u32 = 0o755;
const ARG_READY: &str = "__ready";
const FILE_PROBE_COUNT: &str = "probe.count";
const FILE_RUN_ARGS: &str = "run.args";
const FILE_RUN_ENV: &str = "run.env";
/// `run` 段里用 `$dir/run.pid` 记自己的进程号（见超时用例）。
pub(super) const FILE_RUN_PID: &str = "run.pid";
/// 刚写好的脚本可能一时执行不了：别的测试线程正好在 fork，子进程在 exec 之前还带着这个
/// 文件的写句柄，内核报「文件忙」。等那些子进程 exec 完就好了，所以先试跑到成功为止。
const ETXTBSY: i32 = 26;
const READY_ATTEMPTS: u32 = 200;
const READY_RETRY_DELAY: Duration = Duration::from_millis(10);

/// 报告「可用」的 `probe` 段。脚本里 `$proto` 是宿主要求的契约代数，宿主提要求时这里不用改。
pub(crate) const PROBE_USABLE: &str = "echo proto=$proto; echo usable=yes; exit 0";
/// 测试用的资源上限。
pub(super) const TEST_MEMORY_BYTES: usize = 64 * 1024 * 1024;
pub(super) const TEST_CPU_PERCENT: u32 = 50;
pub(super) const TEST_TIMEOUT_SECS: u64 = 30;
pub(super) const TEST_MAX_OUTPUT_BYTES: usize = 4096;

pub(crate) struct FakeLauncher {
    dir: TempDir,
}

impl FakeLauncher {
    /// `probe_body`、`run_body` 是 shell 语句。脚本里 `$dir` 是记录文件所在目录，`$proto` 是宿主要求的
    /// 契约代数（不 export）。
    pub(crate) fn new(probe_body: &str, run_body: &str) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        // 启动器的环境被宿主清空，脚本自己给 PATH；不 export，所以不会出现在记下的环境里。
        let script = format!(
            "#!/bin/sh\n\
             PATH=/usr/bin:/bin\n\
             dir=${{0%/*}}\n\
             proto={REQUIRED_LAUNCHER_PROTO}\n\
             case \"$1\" in\n\
             {ARG_READY}) exit 0 ;;\n\
             probe)\n\
             echo x >> \"$dir/{FILE_PROBE_COUNT}\"\n\
             {probe_body}\n\
             ;;\n\
             run)\n\
             printf '%s\\n' \"$@\" > \"$dir/{FILE_RUN_ARGS}\"\n\
             env > \"$dir/{FILE_RUN_ENV}\"\n\
             {run_body}\n\
             ;;\n\
             esac\n\
             exit 99\n"
        );
        let path = dir.path().join(SCRIPT_NAME);
        fs::write(&path, script).expect("write fake launcher");
        fs::set_permissions(&path, fs::Permissions::from_mode(SCRIPT_MODE)).expect("chmod");
        wait_until_runnable(&path);
        Self { dir }
    }

    pub(crate) fn path(&self) -> PathBuf {
        self.dir.path().join(SCRIPT_NAME)
    }

    pub(super) fn record_path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    /// `probe` 被调了几次。
    pub(crate) fn probe_count(&self) -> usize {
        fs::read_to_string(self.record_path(FILE_PROBE_COUNT))
            .map(|text| text.lines().count())
            .unwrap_or(0)
    }

    /// `run` 收到的参数，一行一个；没被调过时为 `None`。
    pub(crate) fn run_args(&self) -> Option<Vec<String>> {
        let text = fs::read_to_string(self.record_path(FILE_RUN_ARGS)).ok()?;
        Some(text.lines().map(str::to_owned).collect())
    }

    /// `run` 看到的环境，每行 `名字=值`。
    pub(crate) fn run_env(&self) -> Vec<String> {
        fs::read_to_string(self.record_path(FILE_RUN_ENV))
            .expect("run env recorded")
            .lines()
            .map(str::to_owned)
            .collect()
    }
}

/// 假的 `systemd-run`（`linux_cgroup_test_support.rs`）也是当场写的脚本，同样先过这一步。
pub(super) fn wait_until_runnable(script: &Path) {
    for _ in 0..READY_ATTEMPTS {
        match Command::new(script).arg(ARG_READY).status() {
            Ok(status) if status.success() => return,
            Err(error) if error.raw_os_error() == Some(ETXTBSY) => {
                std::thread::sleep(READY_RETRY_DELAY);
            }
            other => panic!("fake launcher is not runnable: {other:?}"),
        }
    }
    panic!("fake launcher stayed busy");
}

/// 一次调用用到的目录和策略。目录都是真的，路径不必是规范形式（假启动器不检查）。
pub(super) struct CallFixture {
    /// 只为持有目录：随这个值一起删。
    _root: TempDir,
    pub policy: SandboxPolicy,
}

impl CallFixture {
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let dir = |name: &str| {
            let path = root.path().join(name);
            fs::create_dir(&path).expect("create fixture dir");
            path
        };
        let policy = SandboxPolicy {
            readonly_roots: vec![dir("skill")],
            executable_roots: vec![dir("runtime")],
            writable_roots: vec![dir("workspace")],
            temp_root: dir("temp"),
            network: NetworkPolicy::Deny,
            runtime: RuntimeKind::Bash,
            timeout_secs: TEST_TIMEOUT_SECS,
            max_output_bytes: TEST_MAX_OUTPUT_BYTES,
            memory_bytes: TEST_MEMORY_BYTES,
            cpu_percent: TEST_CPU_PERCENT,
        };
        Self {
            _root: root,
            policy,
        }
    }

    pub(super) fn command(&self) -> SandboxCommand {
        SandboxCommand {
            program: self.policy.executable_roots[0].join("bin/tool"),
            args: vec!["first".into(), "second arg".into()],
            cwd: self.policy.writable_roots[0].clone(),
            env: vec![("SBX_TEST_VISIBLE".into(), "visible-value".into())],
        }
    }
}
