//! 长驻 Worker 配真 `systemd-run`、真启动器的端到端用例，全部 `#[ignore]`：Worker 真的待在自己的
//! scope 里、内存和 CPU 上限真写进去了，放手或者强杀以后进程、scope、slice 都不留。前提见
//! `linux_cgroup_e2e_tests.rs` 的文件头，两个环境变量见 `linux_e2e_support.rs` 的文件头。
//!
//! 运行：`… cargo test --lib security::sandbox::linux_worker::group_e2e_tests -- --ignored --test-threads=1`
//!
//! 模块名不以 `e2e_` 开头，和 `linux_cgroup_e2e_tests.rs` 那边一个道理：别的端到端用例按 `e2e_` 前缀成组跑、
//! 按条数核对，那些组不给期望值。不要顺手改成 `e2e_` 开头。

use std::ffi::OsString;
use std::path::PathBuf;

use tempfile::TempDir;

use super::super::linux::GroupGate;
use super::super::linux_e2e_support::{
    assert_nothing_left, cgroup_dir, cgroups_of_processes_with, is_a_scope_of_its_own, own_cgroup,
    processes_with, real_launcher, scope_expected, wait_until, ScopeLimits,
};
use super::super::linux_probe::ProbeGate;
use super::{spawn_worker_with, SandboxedWorker, WorkerCommand, WorkerRoots};
use crate::security::skill_script::WorkerTemp;

const SLEEP: &str = "/usr/bin/sleep";
const WORKER_MEMORY_BYTES: u64 = 256 * 1024 * 1024;
const WORKER_CPU_PERCENT: u32 = 50;

/// 一个起来了的 Worker（沙箱里是一个一直睡的进程），和它跑起来以后从宿主看到的东西。
struct Running {
    /// 只为持有目录：随这个值一起删。
    _package: TempDir,
    worker: SandboxedWorker,
    marker: String,
    /// Worker 的进程所在的 cgroup：套了 scope 时是那个 scope，没套时是测试进程自己的。
    cgroup: String,
    limits: ScopeLimits,
}

/// `tag` 让同一个测试进程里的两条用例的标记不重样。
async fn start(tag: u32) -> Running {
    let package = tempfile::tempdir().expect("tempdir");
    let package_root = package.path().canonicalize().expect("canonical tempdir");
    let roots = WorkerRoots {
        package_root,
        runtime_dir: None,
        data_dir: None,
    };
    // 睡眠时长带上本进程号，当作在 /proc 里认这个进程的标记。
    let marker = format!("8640{tag}.{}", std::process::id());
    let command = WorkerCommand {
        program: PathBuf::from(SLEEP),
        args: vec![OsString::from(&marker)],
        env: Vec::new(),
        memory_bytes: WORKER_MEMORY_BYTES,
        cpu_percent: Some(WORKER_CPU_PERCENT),
    };
    let launcher = real_launcher();
    let worker = tokio::task::spawn_blocking(move || {
        spawn_worker_with(
            &launcher,
            &ProbeGate::new(),
            &GroupGate::new(),
            &[],
            WorkerTemp::in_own_base,
            &roots,
            command,
        )
    })
    .await
    .expect("spawn task")
    .expect("spawn worker");

    // 等沙箱里那个 sleep 真的起来：它的命令行整个就是 `sleep <标记>`。启动器和 bwrap 的命令行里也有
    // 这两段，但前面还有它们自己的选项。到这时 `systemd-run` 早已换成启动器，带标记的进程都该在
    // 同一个 cgroup 里了。
    let sleeping = format!("{SLEEP}\0{marker}\0");
    wait_until("Worker 没有跑起来", || {
        processes_with(&marker)
            .iter()
            .any(|(cmdline, _)| *cmdline == sleeping)
    })
    .await;
    let cgroups = cgroups_of_processes_with(&marker);
    assert_eq!(cgroups.len(), 1, "Worker 的进程要全在同一个 cgroup 里");
    let cgroup = cgroups.into_iter().next().expect("one cgroup");
    let limits = ScopeLimits::read(&cgroup);
    println!("worker cgroup: {cgroup}; limits there: {limits:?}");
    Running {
        _package: package,
        worker,
        marker,
        cgroup,
        limits,
    }
}

/// 套了 scope 时：那个 scope 不是测试进程自己的 cgroup，内存上限是清单的每进程上限推出来的数，CPU 配额是
/// 清单的百分比乘核数；Worker 拿着它那一组。
fn assert_scope_and_limits(running: &Running) {
    if !scope_expected() {
        assert_eq!(running.cgroup, own_cgroup());
        assert!(running.worker.group.is_none());
        return;
    }
    assert!(is_a_scope_of_its_own(&running.cgroup));
    assert!(running.worker.group.is_some());
    running
        .limits
        .assert_as_planned(WORKER_MEMORY_BYTES, WORKER_CPU_PERCENT);
}

/// 不调结束直接放手（宿主崩在半路时就是这样）：进程靠 `kill_on_drop`，slice 靠放手时在后台收。
#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn dropped_worker_leaves_no_process_no_scope_and_no_slice_behind() {
    let running = start(1).await;
    assert_scope_and_limits(&running);
    let marker = running.marker.clone();
    drop(running);
    assert_nothing_left(&marker).await;
}

/// 强杀外层进程（套了 scope 时它是 `systemd-run` 换成的启动器）并等它退出：进程和 scope 这时就不留；
/// slice 要等拿着 Worker 的一方放手才收。
#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn killed_worker_leaves_no_process_and_no_scope_and_its_slice_goes_when_let_go() {
    let mut running = start(2).await;
    assert_scope_and_limits(&running);
    running.worker.child.kill().await.expect("kill");
    let marker = running.marker.clone();
    wait_until("Worker 被强杀后沙箱里的进程还在", || {
        processes_with(&marker).is_empty()
    })
    .await;
    if scope_expected() {
        let scope = cgroup_dir(&running.cgroup);
        wait_until("Worker 被强杀后那个 scope 还留着", || {
            !scope.exists()
        })
        .await;
    }
    drop(running);
    assert_nothing_left(&marker).await;
}
