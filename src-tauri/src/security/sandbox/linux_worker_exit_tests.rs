//! Worker 自己退出之后，下一次启动前重不重新探测。经假启动器真的起进程，探测结论是用例自己的一份。
//! 整组上限那一份结论什么时候作废在最后一条，不起进程。

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use tempfile::TempDir;

use super::super::super::linux::no_groups;
use super::super::super::linux_probe::ProbeGate;
use super::super::super::linux_test_support::{FakeLauncher, PROBE_USABLE};
use super::super::super::SandboxError;
use super::super::tests::command;
use super::super::{spawn_worker_with, SandboxedWorker, WorkerRoots};
use super::note_exit;
use crate::security::skill_script::WorkerTemp;

/// 启动器自身失败的样子：stderr 一行报错，以 125 退出。
const RUN_LAUNCHER_FAILED: &str =
    "echo 'stabledge-sandbox: SBX_USERNS_DENIED: made up for the test' >&2; exit 125";
/// Worker 自己出错退出。
const RUN_WORKER_FAILED: &str = "exit 3";
/// 一直不退出的 Worker。
const RUN_STAYS: &str = "exec cat";
/// 头一次探测报「可用」，之后都报「不可用」。假启动器每次探测先往 `$dir/probe.count` 追加一行
/// （`linux_test_support.rs`），这里数行数。
const PROBE_USABLE_ONCE: &str = "if [ \"$(wc -l < \"$dir/probe.count\")\" -gt 1 ]; then \
     echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1; fi; \
     echo proto=$proto; echo usable=yes; exit 0";
const LAUNCHER_FAILED_EXIT_CODE: i32 = 125;

/// 一个假启动器、真实存在的包目录和解释器目录、一份自己的探测结论。
struct Fixture {
    /// 只为持有目录：随这个值一起删。
    _root: TempDir,
    launcher: FakeLauncher,
    roots: WorkerRoots,
    gate: Arc<ProbeGate>,
}

impl Fixture {
    fn new(probe_body: &str, run_body: &str) -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let base = root.path().canonicalize().expect("canonical tempdir");
        let dir = |name: &str| -> PathBuf {
            let path = base.join(name);
            fs::create_dir_all(&path).expect("create fixture dir");
            path
        };
        let roots = WorkerRoots {
            package_root: dir("package"),
            runtime_dir: Some(dir("runtime/bin")),
            data_dir: None,
        };
        Self {
            _root: root,
            launcher: FakeLauncher::new(probe_body, run_body),
            roots,
            gate: Arc::new(ProbeGate::new()),
        }
    }

    /// 照正式调用方的样子，在 tokio 的阻塞线程上启动。
    async fn start(&self) -> Result<SandboxedWorker, SandboxError> {
        let (launcher, roots, gate) = (self.launcher.path(), self.roots.clone(), self.gate.clone());
        let runtime_dir = roots.runtime_dir.clone().expect("runtime dir");
        let command = command(&runtime_dir.join("python3").to_string_lossy());
        tokio::task::spawn_blocking(move || {
            spawn_worker_with(
                &launcher,
                &gate,
                &no_groups(),
                &[],
                WorkerTemp::in_own_base,
                &roots,
                command,
            )
        })
        .await
        .expect("spawn task")
    }

    /// 启动一个 Worker，等它自己退出，把退出码交给被测的函数；返回那个退出码。
    async fn start_and_report_exit(&self) -> Option<i32> {
        let mut worker = self.start().await.expect("worker starts");
        let status = worker.child.wait().await.expect("wait");
        note_exit(&self.gate, &no_groups(), status.code());
        status.code()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn launcher_failure_exit_makes_the_next_start_probe_again() {
    let fixture = Fixture::new(PROBE_USABLE, RUN_LAUNCHER_FAILED);
    let code = fixture.start_and_report_exit().await;
    assert_eq!(code, Some(LAUNCHER_FAILED_EXIT_CODE));
    assert_eq!(fixture.launcher.probe_count(), 1);

    let _second = fixture.start().await.expect("second start");
    assert_eq!(fixture.launcher.probe_count(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn when_the_new_probe_fails_the_next_start_is_refused_without_running_anything() {
    let fixture = Fixture::new(PROBE_USABLE_ONCE, RUN_LAUNCHER_FAILED);
    fixture.start_and_report_exit().await;
    let recorded = fixture.launcher.record_path("run.args");
    fs::remove_file(&recorded).expect("forget the first run");

    let second = fixture.start().await;
    assert!(matches!(second, Err(SandboxError::Unavailable)));
    assert_eq!(fixture.launcher.probe_count(), 2);
    // 第二次没走到 `run`。
    assert!(fixture.launcher.run_args().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn other_exit_codes_leave_the_probe_alone() {
    let fixture = Fixture::new(PROBE_USABLE, RUN_WORKER_FAILED);
    let code = fixture.start_and_report_exit().await;
    assert_eq!(code, Some(3));

    let _second = fixture.start().await.expect("second start");
    assert_eq!(fixture.launcher.probe_count(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn worker_ended_by_the_host_leaves_the_probe_alone() {
    let fixture = Fixture::new(PROBE_USABLE, RUN_STAYS);
    let mut worker = fixture.start().await.expect("worker starts");
    worker.child.start_kill().expect("kill");
    let status = worker.child.wait().await.expect("wait");
    // 被信号结束的没有退出码。
    assert_eq!(status.code(), None);
    note_exit(&fixture.gate, &no_groups(), status.code());

    let _second = fixture.start().await.expect("second start");
    assert_eq!(fixture.launcher.probe_count(), 1);
}

/// 整组上限的结论：退出码非 0 就作废（分不清是 `systemd-run` 没起来还是 Worker 自己退的），正常退出和
/// 被宿主结束的不动。
#[test]
fn any_non_zero_exit_forgets_the_group_verdict() {
    let cases = [
        (Some(1), false),
        (Some(3), false),
        (Some(LAUNCHER_FAILED_EXIT_CODE), false),
        (Some(0), true),
        (None, true),
    ];
    for (exit_code, still_settled) in cases {
        let groups = no_groups();
        note_exit(&ProbeGate::new(), &groups, exit_code);
        assert_eq!(groups.is_settled(), still_settled, "{exit_code:?}");
    }
}
