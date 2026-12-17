//! 整组内存上限配真 `systemd-run`、真启动器的端到端用例，全部 `#[ignore]`。前提、环境变量、怎么跑见
//! `linux_cgroup_e2e_tests.rs` 的文件头（这里是它的子模块，跟着一起跑）。
//!
//! 「吃内存」的脚本起一批进程，每个占的都远在每进程上限以内，加起来超过整组上限：每进程上限拦不住它，
//! 只有整组上限拦得住。占内存用的是 `tail`——从管道读一段没有换行的数据，它得整段留在内存里。
//!
//! 超限以后内核怎么杀因系统而异（新的整组一起杀，Ubuntu 22.04 只杀一个、别的进程接着跑），用例不分系统，
//! 两种都得报超限：六个系统各跑一遍就都验到了。

use std::time::{Duration, Instant};

use super::super::cgroup::{FailingRelease, Logs};
use super::super::e2e_tests::bash;
use super::super::GroupGate;
use super::run;
use crate::security::sandbox::linux_e2e_support::{
    assert_nothing_left, own_slices_left, scope_expected,
};
use crate::security::sandbox::linux_test_support::{CallFixture, TEST_MEMORY_BYTES};
use crate::security::sandbox::policy::group_memory_bytes;
use crate::security::sandbox::SandboxError;

/// 每个进程占这么多（每进程上限是 [`TEST_MEMORY_BYTES`]，64M），一共起这么多个。
const EATER_MEGABYTES: u64 = 24;
const EATERS: u64 = 20;
const MEGABYTE: u64 = 1024 * 1024;
/// 占住内存以后再待这么久（秒）：一种是待一会儿自己走，一种是不走。
const HOLDS_BRIEFLY: u32 = 3;
const HOLDS_FOR_GOOD: u32 = 86400;
/// 不走的那种，从起到被结束、报回来最多这么久。远小于调用的时限（30 秒）。
const PROMPTLY: Duration = Duration::from_secs(15);
const MODEST_SCRIPT: &str = "/usr/bin/sleep 2; echo fine";
const SYSTEMCTL: &str = "/usr/bin/systemctl";
const CODE_RELEASE_FAILED: &str = "CGROUP_SLICE_RELEASE_FAILED";

/// 「吃内存」的脚本和认它的进程用的标记（睡眠时长带上本进程号）。主进程等所有子进程走完再退出 0。
fn eaters(hold_secs: u32) -> (String, String) {
    let per_process = u64::try_from(TEST_MEMORY_BYTES).expect("fits");
    let each = EATER_MEGABYTES * MEGABYTE;
    assert!(each < per_process / 2, "每个都远在每进程上限以内");
    assert!(
        each * EATERS > group_memory_bytes(per_process),
        "加起来超过整组上限"
    );
    let marker = format!("{hold_secs}.{}", std::process::id());
    let script = format!(
        "for ((i = 0; i < {EATERS}; i++)); do \
         (/usr/bin/head -c {EATER_MEGABYTES}M /dev/zero; /usr/bin/sleep {marker}) \
         | /usr/bin/tail > /dev/null & done; wait; exit 0"
    );
    (script, marker)
}

/// 这台机器给不出整组上限时，这几条没有可验的。
fn nothing_to_check_here() -> bool {
    if scope_expected() {
        return false;
    }
    println!("this machine gives no group limits: nothing to check");
    true
}

/// 结果的大意（`OneshotOutput` 不能直接打印）。
fn outcome<T>(result: &Result<T, SandboxError>) -> String {
    match result {
        Ok(_) => "came back with its output".to_owned(),
        Err(error) => error.to_string(),
    }
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn call_over_its_group_memory_limit_is_reported_and_leaves_nothing_behind() {
    if nothing_to_check_here() {
        return;
    }
    let call = CallFixture::new();
    let groups = GroupGate::new();
    let (script, marker) = eaters(HOLDS_BRIEFLY);
    let started = Instant::now();
    let result = run(&call, &groups, bash(&call, &script)).await;
    println!(
        "over-limit call: {} after {:?}",
        outcome(&result),
        started.elapsed()
    );
    assert!(matches!(result, Err(SandboxError::MemoryLimitExceeded)));
    // 报回来的时候这一组已经收完：不用等。
    assert_eq!(own_slices_left(), Vec::<String>::new());
    assert_nothing_left(&marker).await;
    // 整组超限不是 `systemd-run` 的毛病：结论照旧记着。
    assert!(groups.is_settled());
}

/// 只杀一个进程的系统上，别的进程（连主进程）会接着待下去：盯到超限就整组结束，不等到调用的时限。
#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn group_that_would_stay_after_going_over_its_limit_is_ended_long_before_the_time_limit() {
    if nothing_to_check_here() {
        return;
    }
    let call = CallFixture::new();
    let groups = GroupGate::new();
    let (script, marker) = eaters(HOLDS_FOR_GOOD);
    let started = Instant::now();
    let result = run(&call, &groups, bash(&call, &script)).await;
    let took = started.elapsed();
    println!(
        "over-limit call that stays: {} after {took:?}",
        outcome(&result)
    );
    assert!(matches!(result, Err(SandboxError::MemoryLimitExceeded)));
    assert!(took < PROMPTLY, "{took:?}");
    assert_nothing_left(&marker).await;
}

/// 组里的进程都不理 SIGTERM（`trap '' TERM` 以后起的进程全继承）：收整组不能指望它们自己走。照样很快收完，
/// 报的是超限，不是「确认不了收没收完」的等待失败。
#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn group_deaf_to_sigterm_is_still_ended_promptly_and_reported_as_over_the_limit() {
    if nothing_to_check_here() {
        return;
    }
    let call = CallFixture::new();
    let groups = GroupGate::new();
    let (script, marker) = eaters(HOLDS_FOR_GOOD);
    let script = format!("trap '' TERM; {script}");
    let started = Instant::now();
    let result = run(&call, &groups, bash(&call, &script)).await;
    let took = started.elapsed();
    println!(
        "over-limit call deaf to SIGTERM: {} after {took:?}",
        outcome(&result)
    );
    assert!(matches!(result, Err(SandboxError::MemoryLimitExceeded)));
    assert!(took < PROMPTLY, "{took:?}");
    assert_eq!(own_slices_left(), Vec::<String>::new());
    assert_nothing_left(&marker).await;
}

#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn of_two_calls_at_once_only_the_one_over_its_limit_is_reported() {
    if nothing_to_check_here() {
        return;
    }
    let (greedy, modest) = (CallFixture::new(), CallFixture::new());
    let groups = GroupGate::new();
    let (script, marker) = eaters(HOLDS_FOR_GOOD);
    let (over, fine) = tokio::join!(
        run(&greedy, &groups, bash(&greedy, &script)),
        run(&modest, &groups, bash(&modest, MODEST_SCRIPT)),
    );
    println!("greedy: {}; modest: {}", outcome(&over), outcome(&fine));
    assert!(matches!(over, Err(SandboxError::MemoryLimitExceeded)));
    let fine = fine.expect("the modest call");
    assert_eq!((fine.exit_code, fine.stdout.as_str()), (0, "fine\n"));
    assert_nothing_left(&marker).await;
}

/// 收 slice 的那一步失败（真 `systemd-run`，`systemctl` 换成只会报错的）：结果不变，日志里有码。
#[tokio::test]
#[ignore = "需要真启动器、用户管理器和期望值，见 linux_cgroup_e2e_tests.rs 文件头"]
async fn slice_that_cannot_be_released_changes_nothing_about_the_result() {
    let Some(failing) = FailingRelease::on_this_machine().await else {
        assert!(!scope_expected(), "探测说给不出，期望值说给得出");
        return;
    };
    let call = CallFixture::new();
    let logs = Logs::capture();
    let result = run(&call, &failing.groups, bash(&call, "echo fine")).await;
    let output = result.expect("run");
    assert_eq!((output.exit_code, output.stdout.as_str()), (0, "fine\n"));
    let text = logs.text();
    assert!(text.contains(CODE_RELEASE_FAILED), "{text}");

    // 留下的那个 slice 就是被叫去收、没收成的那个；它是空的。用真 `systemctl` 收掉，不留给后面的用例。
    let left = own_slices_left();
    println!("left behind by the failing release: {left:?}");
    assert_eq!(left.len(), 1);
    assert_eq!(failing.asked(), [format!("--user stop {}", left[0])]);
    let stopped = std::process::Command::new(SYSTEMCTL)
        .args(["--user", "stop", &left[0]])
        .status()
        .expect("systemctl");
    assert!(stopped.success());
    assert_eq!(own_slices_left(), Vec::<String>::new());
}
