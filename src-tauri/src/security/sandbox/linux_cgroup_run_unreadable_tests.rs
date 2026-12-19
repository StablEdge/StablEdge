//! 没盯到超限、退出以后又读不出计数（`linux_cgroup_run.rs` 文件头表的最后一行）：结果照原样交、日志里记什么、
//! 下次调用重新探测。假机器和起进程的函数用 `linux_cgroup_run_tests.rs` 的。

use std::cell::Cell;
use std::time::Duration;

use tokio::runtime::Handle;

use super::super::test_support::Machine;
use super::super::{GroupGate, Logs, REASON_SLICE_UNUSABLE};
use super::tests::{
    machine, scope_on, spawn, CODE_OVER_LIMIT, EXITS_WITH_0, EXITS_WITH_3, LIMITS, LONG_LIMIT,
    SHORT_LIMIT, STAYS,
};
use super::{supervise, GroupRun};
use crate::security::sandbox::SandboxError;

/// 这层 slice 的计数文件读不懂；整层目录不在推出来的位置。
const GARBLES_THE_COUNTER: &str = "echo garbled > \"$slice_dir/memory.events\"";
const REMOVES_THE_SLICE: &str = "rm -rf \"$slice_dir\"";
const CODE_UNREADABLE: &str = "CGROUP_EVENTS_UNREADABLE";
/// 标准库写退出码 3 的写法，日志里的「进程怎么结束的」就是它。
const ENDED_WITH_3: &str = "exit status: 3";
const ENDED_BY_TIMEOUT: &str = "SANDBOX_TIMEOUT";

/// 记着「这台机器给得出」的探测结论。
fn settled_on(machine: &Machine) -> GroupGate {
    let gate = GroupGate::new();
    gate.settle(Ok(machine.support(true, true, true)));
    gate
}

/// 套着整组上限跑一遍，到 `limit` 为止；`gate` 是这次调用依据的探测结论。
async fn run(
    machine: &Machine,
    gate: &GroupGate,
    script: &str,
    limit: Duration,
) -> Result<Option<i32>, SandboxError> {
    let scope = scope_on(machine);
    let group = GroupRun::start(&scope, &Handle::current());
    let mut child = spawn(Some(&scope), script);
    let status = supervise(&mut child, limit, Some(group), gate).await?;
    Ok(status.code())
}

/// 退出 0 又判不了有没有超限：照样交（报成失败的话调用方会重跑一个其实跑成了的脚本），但不能不出声。
#[tokio::test]
async fn exit_zero_whose_counter_cannot_be_read_keeps_its_status_and_is_logged() {
    for unreadable in [GARBLES_THE_COUNTER, REMOVES_THE_SLICE] {
        let machine = machine(&[unreadable]);
        let gate = settled_on(&machine);
        let logs = Logs::capture();
        let result = run(&machine, &gate, EXITS_WITH_0, LONG_LIMIT).await;
        assert_eq!(result.expect("status"), Some(0), "{unreadable}");
        let text = logs.text();
        assert!(text.contains(CODE_UNREADABLE), "{unreadable}: {text}");
        assert!(!text.contains(CODE_OVER_LIMIT), "{unreadable}: {text}");
        assert!(machine.slices().is_empty(), "{unreadable}");
        assert!(!gate.is_settled(), "{unreadable}: 探测结论要作废");
    }
}

/// 不重新探测的话，状态里一直写着整组内存上限在强制，实际上超没超已经判不了。
#[tokio::test]
async fn call_after_an_unreadable_counter_probes_again() {
    let machine = machine(&[REMOVES_THE_SLICE]);
    let gate = settled_on(&machine);
    let result = run(&machine, &gate, EXITS_WITH_0, LONG_LIMIT).await;
    assert_eq!(result.expect("status"), Some(0));

    let probes = Cell::new(0);
    let probe = || {
        probes.set(probes.get() + 1);
        std::future::ready(Err(REASON_SLICE_UNUSABLE))
    };
    let scope = gate.scope_with(probe, LIMITS, &[]).await;
    assert_eq!(probes.get(), 1, "下一次调用要重新探测");
    assert_eq!(scope, None, "探到给不出，这一次就不套这一层");
}

/// 退出非 0、到时限的也一样：结果照原样，日志里带上它是怎么结束的，探测结论作废。
#[tokio::test]
async fn failure_whose_counter_cannot_be_read_stays_what_it_was_and_is_logged() {
    let machine = machine(&[REMOVES_THE_SLICE]);
    let logs = Logs::capture();

    let gate = settled_on(&machine);
    let result = run(&machine, &gate, EXITS_WITH_3, LONG_LIMIT).await;
    assert_eq!(result.expect("status"), Some(3));
    assert!(!gate.is_settled(), "退出非 0：探测结论要作废");

    let gate = settled_on(&machine);
    let result = run(&machine, &gate, STAYS, SHORT_LIMIT).await;
    assert!(matches!(result, Err(SandboxError::Timeout)), "{result:?}");
    assert!(!gate.is_settled(), "到时限：探测结论要作废");

    let text = logs.text();
    assert_eq!(text.matches(CODE_UNREADABLE).count(), 2, "{text}");
    assert!(text.contains(ENDED_WITH_3), "{text}");
    assert!(text.contains(ENDED_BY_TIMEOUT), "{text}");
}
