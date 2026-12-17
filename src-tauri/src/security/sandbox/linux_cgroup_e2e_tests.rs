//! 整组资源上限配真 `systemd-run`、真启动器的端到端用例，全部 `#[ignore]`。别的用例用的都是假
//! `systemd-run`，只验宿主这一侧；这里验的是：真起得来 scope、上限真写进了 cgroup、参数原样到达、
//! 超时和非 0 退出时的收场、用过的 slice 不留。整组内存超限的几条在 `linux_cgroup_memory_e2e_tests.rs`
//! （本模块的子模块，跟着这里一起跑）。
//!
//! 要两个环境变量（启动器的路径、这台机器上该得出什么），见 `linux_e2e_support.rs` 的文件头。
//!
//! 运行：`… cargo test --lib security::sandbox::linux::group_e2e_tests -- --ignored --test-threads=1`。
//! 要在有用户管理器的登录会话里跑（`XDG_RUNTIME_DIR` 指着真的运行时目录）。模块名不以 `e2e_` 开头：
//! 别的端到端用例按 `security::sandbox::linux::e2e_` 这个前缀成组跑，那一组不带期望值，不能把这里的带上。

use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::super::linux_e2e_support::{
    assert_nothing_left, cgroups_of_processes_with, expectation, is_a_scope_of_its_own, own_cgroup,
    own_slices_left, real_launcher, scope_expected, ScopeLimits, EXPECT_CPU, EXPECT_NO_CPU,
};
use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{CallFixture, TEST_CPU_PERCENT, TEST_MEMORY_BYTES};
use super::super::{SandboxCommand, SandboxError};
use super::e2e_tests::bash;
use super::{cgroup, execute_guarded, GroupGate};
use crate::security::exec::OneshotOutput;

const PRINTF: &str = "/usr/bin/printf";
const STARTED_FILE: &str = "started";
const RELEASE_FILE: &str = "release";
const SHORT_TIMEOUT_SECS: u64 = 2;
const POLL: Duration = Duration::from_millis(50);
/// 等脚本跑起来最多这么久。
const DEADLINE: Duration = Duration::from_secs(10);
const SCRIPT_EXIT: i32 = 3;
/// 新版 `systemd-run` 默认会改写的几种写法，加上反斜杠、引号、空格、非 ASCII 字符。
const TRICKY_ARGS: [&str; 8] = [
    "a$$b",
    "${HOME}",
    "$HOME",
    "%h%%",
    "back\\slash",
    "it's",
    "two words",
    "中",
];

/// 用真启动器、给的整组上限结论执行一次。没有要护住的目录。
async fn run(
    call: &CallFixture,
    groups: &GroupGate,
    command: SandboxCommand,
) -> Result<OneshotOutput, SandboxError> {
    let launcher = real_launcher();
    let gate = ProbeGate::new();
    let protected = Some(Vec::new());
    execute_guarded(&launcher, &gate, groups, protected, command, &call.policy).await
}

/// 调用还在跑的时候从宿主看到的：它的进程在哪些 cgroup，和（只有一个时）那个 cgroup 的几个上限。
struct Observed {
    cgroups: Vec<String>,
    limits: Option<ScopeLimits>,
}

/// 起一个等着放行的脚本，等它跑起来以后看它在哪个 cgroup、上限是多少，再放行并等它结束。
/// scope 带着 `--collect`，调用一结束就没了，所以上限只能趁它还在的时候看。
async fn observe_while_running(call: &CallFixture, groups: &GroupGate) -> Observed {
    let workspace = call.policy.writable_roots[0].clone();
    let marker = format!("sbx-e2e-group-{}", std::process::id());
    let script = format!(
        ": {marker}; touch {STARTED_FILE}; while [ ! -e {RELEASE_FILE} ]; do /usr/bin/sleep 0.1; done"
    );
    let running = run(call, groups, bash(call, &script));
    tokio::pin!(running);
    let deadline = Instant::now() + DEADLINE;
    let observed = loop {
        tokio::select! {
            _ = &mut running => panic!("脚本还没被放行，调用就结束了"),
            () = tokio::time::sleep(POLL) => {
                if workspace.join(STARTED_FILE).exists() {
                    let cgroups = cgroups_of_processes_with(&marker);
                    let limits = match cgroups.as_slice() {
                        [only] => Some(ScopeLimits::read(only)),
                        _ => None,
                    };
                    break Observed { cgroups, limits };
                }
                assert!(Instant::now() < deadline, "脚本没有跑起来");
            }
        }
    };
    fs::write(workspace.join(RELEASE_FILE), b"").expect("release the script");
    let output = running.await.expect("run");
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_nothing_left(&marker).await;
    observed
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见文件头"]
async fn status_report_says_what_this_machine_really_gives() {
    let report = cgroup::refresh(&GroupGate::new()).await;
    println!(
        "group limits report: memory_enforced={} cpu_enforced={} reason={:?}",
        report.memory_enforced, report.cpu_enforced, report.reason
    );
    let expected = expectation();
    match expected.as_str() {
        EXPECT_CPU => assert!(report.cpu_enforced && report.reason.is_none()),
        EXPECT_NO_CPU => assert!(!report.cpu_enforced && report.reason.is_none()),
        reason => assert_eq!(report.reason.as_deref(), Some(reason)),
    }
    // 整组上限给得出，内存那一项就有。
    assert_eq!(report.memory_enforced, report.reason.is_none());
    // 探测自己试用的那个 slice 也收掉了。
    assert_eq!(own_slices_left(), Vec::<String>::new());
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见文件头"]
async fn call_runs_in_its_own_scope_with_the_planned_memory_and_cpu_limits() {
    let call = CallFixture::new();
    let groups = GroupGate::new();
    let observed = observe_while_running(&call, &groups).await;
    let own = own_cgroup();
    println!(
        "cgroups of the call's processes: {:?}; limits there: {:?}; this process: {own}",
        observed.cgroups, observed.limits
    );
    if !scope_expected() {
        // 不套这一层时，调用的进程就在测试进程自己的 cgroup 里。
        assert_eq!(observed.cgroups, [own]);
        return;
    }
    assert_eq!(
        observed.cgroups.len(),
        1,
        "一次调用的进程要全在同一个 cgroup 里"
    );
    assert!(is_a_scope_of_its_own(&observed.cgroups[0]));
    let per_process = u64::try_from(TEST_MEMORY_BYTES).expect("fits");
    let limits = observed.limits.expect("limits of the scope");
    limits.assert_as_planned(per_process, TEST_CPU_PERCENT);
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见文件头"]
async fn arguments_reach_the_program_byte_for_byte_through_a_real_scope() {
    let call = CallFixture::new();
    let mut args = vec![OsString::from("%s\n")];
    args.extend(TRICKY_ARGS.iter().map(OsString::from));
    let command = SandboxCommand {
        program: PathBuf::from(PRINTF),
        args,
        cwd: call.policy.writable_roots[0].clone(),
        env: Vec::new(),
    };
    let groups = GroupGate::new();
    let output = run(&call, &groups, command).await.expect("run");
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    let expected: String = TRICKY_ARGS.iter().flat_map(|arg| [*arg, "\n"]).collect();
    assert_eq!(output.stdout, expected);
    assert!(groups.is_settled());
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见文件头"]
async fn timed_out_call_leaves_no_process_no_scope_and_no_slice_behind() {
    let mut call = CallFixture::new();
    call.policy.timeout_secs = SHORT_TIMEOUT_SECS;
    let marker = format!("86400.{}", std::process::id());
    let script = format!("/usr/bin/sleep {marker} & /usr/bin/sleep {marker}");
    let groups = GroupGate::new();
    let running = run(&call, &groups, bash(&call, &script));
    tokio::pin!(running);
    // 调用还在跑的时候，它的进程待过的 cgroup（留最后一次看到的）。
    let mut seen = Vec::new();
    let result = loop {
        tokio::select! {
            result = &mut running => break result,
            () = tokio::time::sleep(POLL) => {
                let now = cgroups_of_processes_with(&marker);
                if !now.is_empty() {
                    seen = now;
                }
            }
        }
    };
    assert!(matches!(result, Err(SandboxError::Timeout)));
    println!("cgroups of the timed-out call's processes: {seen:?}");
    if scope_expected() {
        // 套上了：它的进程都待在一个不是测试进程自己的 scope 里。
        assert!(!seen.is_empty());
        assert!(seen.iter().all(|place| is_a_scope_of_its_own(place)));
    }
    assert_nothing_left(&marker).await;
    // 超时被结束的不触发重新探测。
    assert!(groups.is_settled());
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见文件头"]
async fn non_zero_exit_comes_back_as_it_is_and_only_makes_the_next_call_probe_again() {
    let call = CallFixture::new();
    let groups = GroupGate::new();
    let script = format!("echo ran >> count.txt; exit {SCRIPT_EXIT}");
    let output = run(&call, &groups, bash(&call, &script))
        .await
        .expect("run");
    assert_eq!(output.exit_code, SCRIPT_EXIT);
    // 绝不去掉这一层重跑：脚本只执行了一次。
    let count = fs::read_to_string(call.policy.writable_roots[0].join("count.txt")).expect("count");
    assert_eq!(count, "ran\n");
    // 套了这一层的，结论作废；没套的（本机给不出）结论照旧记着。
    assert_eq!(groups.is_settled(), !scope_expected());

    let call = CallFixture::new();
    let output = run(&call, &groups, bash(&call, "exit 0"))
        .await
        .expect("run");
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert!(groups.is_settled());
    assert_eq!(own_slices_left(), Vec::<String>::new());
}

/// 整组内存超限的那几条。
#[path = "linux_cgroup_memory_e2e_tests.rs"]
mod memory;
