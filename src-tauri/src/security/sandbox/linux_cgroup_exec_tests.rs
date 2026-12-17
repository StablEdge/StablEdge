//! 整组资源上限接进两条执行路径以后：假 `systemd-run` 排在假启动器前面，验宿主这一侧——命令怎么拼、
//! 结果怎么交回、什么时候让下一次调用重新探测、整组内存超限怎么报、用过的 slice 收没收。真 `systemd-run` 的行为由
//! 虚拟机里的端到端用例管。各种结束法的细账在 `linux_cgroup_run_tests.rs`，这里只验接线。

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::super::{execute_guarded, no_groups};
use super::test_support::{
    Machine, ACCEPTS_ALL, CONTROLLERS_WITH_CPU, MARKS_OVER_LIMIT, RUNS_VERBATIM, STOP_FAILS,
};
use super::{GroupGate, Logs};
use crate::security::exec::OneshotOutput;
use crate::security::sandbox::linux_probe::ProbeGate;
use crate::security::sandbox::linux_test_support::{
    CallFixture, FakeLauncher, PROBE_USABLE, TEST_MEMORY_BYTES,
};
use crate::security::sandbox::linux_worker::{self, spawn_worker_with, WorkerRoots};
use crate::security::sandbox::policy::group_memory_bytes;
use crate::security::sandbox::SandboxError;
use crate::security::skill_script::WorkerTemp;

/// 一上来就报错退出的 `systemd-run`（比如用户管理器刚好不在了）。
const REFUSES_EVERYTHING: &str = "exit 1";
const SYSTEMD_RUN_FAILED_EXIT: i32 = 1;
const SCRIPT_EXIT: i32 = 3;
const RUN_OK: &str = "echo out; exit 0";
const RUN_FAILS: &str = "exit 3";
const RUN_HANGS: &str = "exec sleep 30";
/// 把标准输入原样写回标准输出，当一个会回话的 Worker。
const RUN_ECHO: &str = "exec cat";
const SHORT_TIMEOUT_SECS: u64 = 1;
const CPU_PROPERTY_PREFIX: &str = "CPUQuota=";
const MEMORY_PROPERTY_PREFIX: &str = "MemoryMax=";
const CODE_RELEASE_FAILED: &str = "CGROUP_SLICE_RELEASE_FAILED";
/// 「立刻」的上限：远小于用例的调用时限和 [`RUN_HANGS`] 睡的时间。
const PROMPTLY: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(20);

fn machine(check: &str) -> Machine {
    Machine::new(check, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU))
}

/// 一起来就把这次调用那层 slice 的计数写成「整组超限」的假机器。
fn machine_over_the_limit() -> Machine {
    let run = format!("{MARKS_OVER_LIMIT}\n{RUNS_VERBATIM}");
    Machine::new(ACCEPTS_ALL, &run, Some(CONTROLLERS_WITH_CPU))
}

/// 已经定为「这台假机器给得出」的结论。
fn usable_on(machine: &Machine) -> GroupGate {
    let groups = GroupGate::new();
    groups.settle(Ok(machine.support(true, true, true)));
    groups
}

async fn run(
    launcher: &FakeLauncher,
    groups: &GroupGate,
    call: &CallFixture,
) -> Result<OneshotOutput, SandboxError> {
    let gate = ProbeGate::new();
    let command = call.command();
    let protected = Some(Vec::new());
    let launcher = launcher.path();
    execute_guarded(&launcher, &gate, groups, protected, command, &call.policy).await
}

/// 假 `systemd-run` 收到的参数里，`--` 后面的那一段。
fn after_separator(machine: &Machine) -> Vec<String> {
    let args = machine.last_args();
    let separator = args.iter().position(|arg| arg == "--").expect("有 --");
    args[separator + 1..].to_vec()
}

#[tokio::test]
async fn scoped_call_runs_the_same_launcher_command_behind_systemd_run() {
    let machine = machine(ACCEPTS_ALL);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let output = run(&launcher, &groups, &CallFixture::new()).await;
    let output = output.expect("run");
    assert_eq!((output.exit_code, output.stdout.as_str()), (0, "out\n"));

    assert_eq!(machine.calls(), 1);
    let leading = machine.last_args();
    assert!(leading
        .iter()
        .any(|arg| arg.starts_with(CPU_PROPERTY_PREFIX)));
    // 整组内存上限是每进程上限推出来的那个数。
    let group_bytes = group_memory_bytes(u64::try_from(TEST_MEMORY_BYTES).expect("fits"));
    assert!(leading.contains(&format!("{MEMORY_PROPERTY_PREFIX}{group_bytes}")));
    // 启动器和它的参数原样跟在后面。
    let launcher_path = launcher.path().to_string_lossy().into_owned();
    let mut expected = vec![launcher_path];
    expected.extend(launcher.run_args().expect("启动器被调用"));
    assert_eq!(after_separator(&machine), expected);
    // 运行时目录只进启动器进程的环境，不点名转给脚本。
    let runtime_dir = machine.runtime_dir().into_string().expect("utf-8 path");
    let env = launcher.run_env();
    assert!(env.contains(&format!("XDG_RUNTIME_DIR={runtime_dir}")));
    assert!(!expected.iter().any(|arg| arg == "XDG_RUNTIME_DIR"));
    assert!(groups.is_settled(), "成功的调用不让结论作废");
    // 返回时这次用的 slice 已经收掉。
    assert_eq!(machine.stops().len(), 1);
    assert!(machine.slices().is_empty());
}

/// 整组内存超限：不管退出码是几都报超限，不交输出；结论照旧记着（不是 `systemd-run` 的毛病）。
#[tokio::test]
async fn call_whose_group_went_over_its_memory_limit_is_reported_whatever_it_exited_with() {
    for run_body in [RUN_OK, RUN_FAILS] {
        let machine = machine_over_the_limit();
        let groups = usable_on(&machine);
        let launcher = FakeLauncher::new(PROBE_USABLE, run_body);
        let result = run(&launcher, &groups, &CallFixture::new()).await;
        assert!(
            matches!(result, Err(SandboxError::MemoryLimitExceeded)),
            "{run_body}"
        );
        assert!(machine.slices().is_empty());
        assert!(groups.is_settled());
    }
}

/// 只杀一个进程的系统上主进程可能一直不退：盯到超限就结束它，不等到调用的时限。
#[tokio::test]
async fn hanging_call_whose_group_went_over_its_limit_is_ended_long_before_its_time_limit() {
    let machine = machine_over_the_limit();
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_HANGS);
    let started = Instant::now();
    let result = run(&launcher, &groups, &CallFixture::new()).await;
    assert!(matches!(result, Err(SandboxError::MemoryLimitExceeded)));
    assert!(started.elapsed() < PROMPTLY);
    assert!(machine.slices().is_empty());
}

/// slice 收不掉：结果照实交回，只多一行带码的日志。
#[tokio::test]
async fn slice_that_cannot_be_released_changes_nothing_about_the_result() {
    let machine = machine(ACCEPTS_ALL);
    machine.on_stop(STOP_FAILS);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let logs = Logs::capture();
    let output = run(&launcher, &groups, &CallFixture::new()).await;
    let output = output.expect("run");
    assert_eq!((output.exit_code, output.stdout.as_str()), (0, "out\n"));
    assert_eq!(machine.slices().len(), 1);
    let text = logs.text();
    assert!(text.contains(CODE_RELEASE_FAILED), "{text}");
    assert!(groups.is_settled());
}

#[tokio::test]
async fn non_zero_exit_behind_a_scope_is_returned_as_is_and_forgets_the_verdict() {
    let machine = machine(ACCEPTS_ALL);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_FAILS);
    let output = run(&launcher, &groups, &CallFixture::new()).await;
    assert_eq!(output.expect("run").exit_code, SCRIPT_EXIT);
    assert_eq!(machine.calls(), 1, "不重跑");
    assert!(!groups.is_settled(), "下一次调用重新探测");
}

/// `systemd-run` 自己没起来：它的退出码照实交回，启动器一次都没被调（没有去掉这一层再跑一遍）。
#[tokio::test]
async fn failing_systemd_run_is_never_followed_by_an_unscoped_rerun() {
    let machine = machine(REFUSES_EVERYTHING);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let output = run(&launcher, &groups, &CallFixture::new()).await;
    assert_eq!(output.expect("run").exit_code, SYSTEMD_RUN_FAILED_EXIT);
    assert_eq!(machine.calls(), 1);
    assert!(launcher.run_args().is_none());
    assert!(!groups.is_settled());
}

#[tokio::test]
async fn timeout_behind_a_scope_keeps_the_verdict() {
    let machine = machine(ACCEPTS_ALL);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_HANGS);
    let mut call = CallFixture::new();
    call.policy.timeout_secs = SHORT_TIMEOUT_SECS;
    let result = run(&launcher, &groups, &call).await;
    assert!(matches!(result, Err(SandboxError::Timeout)));
    assert!(groups.is_settled(), "超时不触发重新探测");
    assert!(machine.slices().is_empty());
}

#[tokio::test]
async fn unscoped_non_zero_exit_leaves_the_verdict_alone() {
    let groups = no_groups();
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_FAILS);
    let output = run(&launcher, &groups, &CallFixture::new()).await;
    assert_eq!(output.expect("run").exit_code, SCRIPT_EXIT);
    assert!(groups.is_settled());
}

/// 真实存在的包目录、解释器目录和数据目录，都是规范路径。
fn worker_roots(base: &tempfile::TempDir) -> WorkerRoots {
    let base = base.path().canonicalize().expect("canonical tempdir");
    let dir = |name: &str| -> PathBuf {
        let path = base.join(name);
        fs::create_dir_all(&path).expect("create fixture dir");
        path
    };
    WorkerRoots {
        package_root: dir("package"),
        runtime_dir: Some(dir("runtime/bin")),
        data_dir: Some(dir("data")),
    }
}

/// 长驻 Worker 也套同一层：三个标准流照样是通的管道，清单里的 CPU 百分比和推出来的整组内存上限到了
/// `systemd-run` 手里；Worker 结束、拿着的一方放手以后，它用的 slice 被收掉。
#[tokio::test(flavor = "multi_thread")]
async fn worker_starts_behind_systemd_run_and_still_talks_over_its_pipes() {
    let machine = machine(ACCEPTS_ALL);
    let groups = usable_on(&machine);
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let base = tempfile::tempdir().expect("tempdir");
    let roots = worker_roots(&base);
    let runtime_dir = roots.runtime_dir.clone().expect("runtime dir");
    let command = linux_worker::tests::command(&runtime_dir.join("python3").to_string_lossy());
    assert!(command.cpu_percent.is_some());
    let group_bytes = group_memory_bytes(command.memory_bytes);
    let launcher_path = launcher.path();
    let spawned = tokio::task::spawn_blocking(move || {
        spawn_worker_with(
            &launcher_path,
            &ProbeGate::new(),
            &groups,
            &[],
            WorkerTemp::in_own_base,
            &roots,
            command,
        )
    });
    let mut worker = spawned.await.expect("spawn task").expect("spawn");
    assert!(worker.group.is_some());

    let mut stdin = worker.child.stdin.take().expect("stdin is a pipe");
    let stdout = worker.child.stdout.take().expect("stdout is a pipe");
    stdin.write_all(b"ping\n").await.expect("write");
    stdin.flush().await.expect("flush");
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .await
        .expect("read");
    assert_eq!(line, "ping\n");

    assert_eq!(machine.calls(), 1);
    assert!(machine
        .last_args()
        .iter()
        .any(|arg| arg.starts_with(CPU_PROPERTY_PREFIX)));
    let launcher_path = launcher.path().to_string_lossy().into_owned();
    assert_eq!(after_separator(&machine).first(), Some(&launcher_path));
    let memory = format!("{MEMORY_PROPERTY_PREFIX}{group_bytes}");
    assert!(machine.last_args().contains(&memory));
    assert_eq!(machine.slices().len(), 1);
    worker.child.start_kill().expect("kill");
    worker.child.wait().await.expect("wait");
    drop(worker);
    let deadline = Instant::now() + PROMPTLY;
    while !machine.slices().is_empty() {
        assert!(Instant::now() < deadline, "Worker 结束以后 slice 还留着");
        tokio::time::sleep(POLL).await;
    }
}
