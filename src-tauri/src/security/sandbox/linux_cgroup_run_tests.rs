//! 一次调用带着整组上限从起到收：各种结束法各交回什么、slice 什么时候收。假 `systemd-run` 后面跑的是
//! `/bin/sh`，不经启动器；计数文件是假机器上的普通文件，由假 `systemd-run` 按用例写。「读不出计数」的那几条在
//! `linux_cgroup_run_unreadable_tests.rs`，用的是这里的假机器和起进程的函数。

use std::ffi::OsString;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use tokio::process::Child;
use tokio::runtime::Handle;

use super::super::slice::{next_stem, RELEASE_FAILED};
use super::super::test_support::{
    Machine, ACCEPTS_ALL, CONTROLLERS_WITH_CPU, MARKS_OVER_LIMIT, RUNS_VERBATIM, STOP_FAILS,
};
use super::super::{launcher_command, GroupGate, GroupLimits, Logs, Scope};
use super::{supervise, GroupRun, WorkerGroup};
use crate::security::sandbox::SandboxError;

const SHELL: &str = "/bin/sh";
pub(super) const LIMITS: GroupLimits = GroupLimits {
    memory_bytes: Some(256 * 1024 * 1024),
    cpu_percent: None,
};
const CORES: u32 = 4;
pub(super) const EXITS_WITH_3: &str = "exit 3";
pub(super) const EXITS_WITH_0: &str = "exit 0";
/// `exec`：让被结束的就是 sleep 本身，不留下它继续睡。
pub(super) const STAYS: &str = "exec sleep 30";
/// 跑得比盯着的那一方两次去读的间隔长，再自己退出 0。
const OUTLASTS_A_TICK: &str = "sleep 1.5; exit 0";
pub(super) const LONG_LIMIT: Duration = Duration::from_secs(30);
pub(super) const SHORT_LIMIT: Duration = Duration::from_secs(1);
/// 「立刻」的上限：远小于 [`LONG_LIMIT`] 和 [`STAYS`] 睡的时间。
const PROMPTLY: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(20);
/// 有进程被杀，但这一组自己没碰到上限（整机内存耗尽时内核挑中了它）。
const MARKS_KILLED_BY_THE_SYSTEM: &str =
    "printf 'low 0\\nhigh 0\\nmax 0\\noom 0\\noom_kill 1\\n' > \"$slice_dir/memory.events\"";
/// 这层 slice 里还留着一个进程。
const LEAVES_A_PROCESS: &str = "echo 4242 > \"$slice_dir/cgroup.procs\"";
pub(super) const CODE_OVER_LIMIT: &str = "SANDBOX_MEMORY_LIMIT_EXCEEDED";

/// 假 `systemd-run` 先做 `before`，再原样执行后面的程序。
pub(super) fn machine(before: &[&str]) -> Machine {
    let mut steps = before.to_vec();
    steps.push(RUNS_VERBATIM);
    Machine::new(ACCEPTS_ALL, &steps.join("\n"), Some(CONTROLLERS_WITH_CPU))
}

pub(super) fn scope_on(machine: &Machine) -> Scope {
    let support = machine.support(true, true, true);
    Scope::plan(&support, LIMITS, CORES, &[], &next_stem()).expect("scope")
}

/// 经这层 scope（没有就直接）起 `/bin/sh -c <script>`。
pub(super) fn spawn(scope: Option<&Scope>, script: &str) -> Child {
    let args = vec![OsString::from("-c"), OsString::from(script)];
    let mut command = launcher_command(scope, Path::new(SHELL), args, Vec::new());
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    command.spawn().expect("spawn")
}

/// 套着整组上限跑一遍，到 `limit` 为止。探测结论用不到，给一份空的。
async fn run(
    machine: &Machine,
    script: &str,
    limit: Duration,
) -> Result<Option<i32>, SandboxError> {
    let scope = scope_on(machine);
    let group = GroupRun::start(&scope, &Handle::current());
    let mut child = spawn(Some(&scope), script);
    let status = supervise(&mut child, limit, Some(group), &GroupGate::new()).await?;
    Ok(status.code())
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + PROMPTLY;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        tokio::time::sleep(POLL).await;
    }
}

#[tokio::test]
async fn call_that_ends_on_its_own_gives_its_status_and_releases_its_slice() {
    let machine = machine(&[]);
    let scope = scope_on(&machine);
    let group = GroupRun::start(&scope, &Handle::current());
    let mut child = spawn(Some(&scope), EXITS_WITH_3);
    let status = supervise(&mut child, LONG_LIMIT, Some(group), &GroupGate::new()).await;
    assert_eq!(status.expect("status").code(), Some(3));
    let stopped = format!("--user stop {}", scope.slice().name());
    assert_eq!(machine.stops(), [stopped]);
    assert!(machine.slices().is_empty());
}

#[tokio::test]
async fn call_past_its_time_is_ended_reported_as_a_timeout_and_released() {
    let machine = machine(&[]);
    let result = run(&machine, STAYS, SHORT_LIMIT).await;
    assert!(matches!(result, Err(SandboxError::Timeout)), "{result:?}");
    assert_eq!(machine.stops().len(), 1);
    assert!(machine.slices().is_empty());
}

#[tokio::test]
async fn group_seen_over_its_limit_while_running_is_ended_at_once() {
    let machine = machine(&[MARKS_OVER_LIMIT]);
    let started = Instant::now();
    let result = run(&machine, STAYS, LONG_LIMIT).await;
    assert!(
        matches!(result, Err(SandboxError::MemoryLimitExceeded)),
        "{result:?}"
    );
    assert!(started.elapsed() < PROMPTLY);
    assert!(machine.slices().is_empty());
}

/// 只杀一个进程的系统上，主进程可能照常退出 0：照样报超限。
#[tokio::test]
async fn exit_code_zero_does_not_hide_a_group_that_went_over_its_limit() {
    let machine = machine(&[MARKS_OVER_LIMIT]);
    let result = run(&machine, EXITS_WITH_0, LONG_LIMIT).await;
    assert!(
        matches!(result, Err(SandboxError::MemoryLimitExceeded)),
        "{result:?}"
    );
    assert!(machine.slices().is_empty());
}

#[tokio::test]
async fn timeout_of_a_group_that_went_over_its_limit_is_reported_as_over_the_limit() {
    let machine = machine(&[MARKS_OVER_LIMIT]);
    let result = run(&machine, STAYS, SHORT_LIMIT).await;
    assert!(
        matches!(result, Err(SandboxError::MemoryLimitExceeded)),
        "{result:?}"
    );
}

#[tokio::test]
async fn process_killed_by_the_system_is_not_reported_as_over_the_limit() {
    let machine = machine(&[MARKS_KILLED_BY_THE_SYSTEM]);
    let result = run(&machine, OUTLASTS_A_TICK, LONG_LIMIT).await;
    assert_eq!(result.expect("status"), Some(0));
}

#[tokio::test]
async fn slice_that_cannot_be_released_leaves_the_result_alone_and_is_logged_once() {
    let machine = machine(&[]);
    machine.on_stop(STOP_FAILS);
    let logs = Logs::capture();
    let result = run(&machine, EXITS_WITH_3, LONG_LIMIT).await;
    assert_eq!(result.expect("status"), Some(3));
    assert_eq!(machine.slices().len(), 1, "留给下次启动清");
    let text = logs.text();
    assert!(text.contains(RELEASE_FAILED), "{text}");
    // 试过一次就不再试。
    tokio::time::sleep(SHORT_LIMIT).await;
    assert_eq!(machine.stops().len(), 1);
}

#[tokio::test]
async fn over_the_limit_is_still_reported_when_the_unreleased_slice_has_no_process() {
    let machine = machine(&[MARKS_OVER_LIMIT]);
    machine.on_stop(STOP_FAILS);
    let result = run(&machine, EXITS_WITH_0, LONG_LIMIT).await;
    assert!(
        matches!(result, Err(SandboxError::MemoryLimitExceeded)),
        "{result:?}"
    );
}

#[tokio::test]
async fn over_the_limit_that_cannot_be_confirmed_settled_is_a_wait_failure() {
    let machine = machine(&[MARKS_OVER_LIMIT, LEAVES_A_PROCESS]);
    machine.on_stop(STOP_FAILS);
    let logs = Logs::capture();
    let result = run(&machine, EXITS_WITH_0, LONG_LIMIT).await;
    assert!(matches!(result, Err(SandboxError::Wait)), "{result:?}");
    let text = logs.text();
    assert!(text.contains(CODE_OVER_LIMIT), "{text}");
}

#[tokio::test]
async fn call_without_a_group_only_waits_for_the_exit_or_the_time_limit() {
    let gate = GroupGate::new();
    let mut child = spawn(None, EXITS_WITH_3);
    let status = supervise(&mut child, LONG_LIMIT, None, &gate).await;
    assert_eq!(status.expect("status").code(), Some(3));
    let mut child = spawn(None, STAYS);
    let result = supervise(&mut child, SHORT_LIMIT, None, &gate).await;
    assert!(matches!(result, Err(SandboxError::Timeout)), "{result:?}");
}

/// 调用中途被取消：这次调用的东西被丢弃，slice 在后台收掉。
#[tokio::test]
async fn cancelled_call_still_releases_its_slice() {
    let machine = machine(&[]);
    let scope = scope_on(&machine);
    let group = GroupRun::start(&scope, &Handle::current());
    let child = spawn(Some(&scope), STAYS);
    until("slice 没建出来", || !machine.slices().is_empty()).await;
    drop((group, child));
    until("取消以后 slice 还留着", || {
        machine.slices().is_empty()
    })
    .await;
    assert_eq!(machine.stops().len(), 1);
}

/// 起进程之前就返回了（比如没起来）：没有 slice，不去叫 `systemctl`。
#[tokio::test]
async fn group_dropped_before_anything_started_asks_for_nothing() {
    let machine = machine(&[]);
    let scope = scope_on(&machine);
    drop(GroupRun::start(&scope, &Handle::current()));
    tokio::time::sleep(SHORT_LIMIT).await;
    assert!(machine.stops().is_empty());
}

#[tokio::test]
async fn worker_group_over_its_limit_is_logged_and_its_slice_stopped() {
    let machine = machine(&[MARKS_OVER_LIMIT]);
    let scope = scope_on(&machine);
    let logs = Logs::capture();
    let _child = spawn(Some(&scope), STAYS);
    let guard = WorkerGroup::guard(&scope, &Handle::current());
    until("超限以后没有去收 slice", || {
        !machine.stops().is_empty()
    })
    .await;
    until("超限以后 slice 还留着", || {
        machine.slices().is_empty()
    })
    .await;
    let text = logs.text();
    assert!(text.contains(CODE_OVER_LIMIT), "{text}");
    // 之后拿着的一方放手：目录已经不在，不再叫 `systemctl`。
    drop(guard);
    tokio::time::sleep(SHORT_LIMIT).await;
    assert_eq!(machine.stops().len(), 1);
}

#[tokio::test]
async fn dropping_the_worker_group_releases_its_slice() {
    let machine = machine(&[]);
    let scope = scope_on(&machine);
    let child = spawn(Some(&scope), STAYS);
    let guard = WorkerGroup::guard(&scope, &Handle::current());
    until("slice 没建出来", || !machine.slices().is_empty()).await;
    drop((guard, child));
    until("Worker 结束以后 slice 还留着", || {
        machine.slices().is_empty()
    })
    .await;
    assert_eq!(
        machine.stops(),
        [format!("--user stop {}", scope.slice().name())]
    );
}
