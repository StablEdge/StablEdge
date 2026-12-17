//! 探测结论怎么记：记一次、作废、写回、哪些调用不探，以及「给不出」的结论有期限。

use std::cell::Cell;
use std::ffi::OsString;
use std::path::PathBuf;
use std::time::Duration;

use super::super::{
    GroupLimits, GroupSupport, Verdict, REASON_MEMORY_NOT_DELEGATED, REASON_PROBE_TIMEOUT,
};
use super::{GroupGate, REFUSAL_TTL};

const CPU_ONLY: GroupLimits = GroupLimits {
    memory_bytes: None,
    cpu_percent: Some(25),
};
const BOTH: GroupLimits = GroupLimits {
    memory_bytes: Some(256 * 1024 * 1024),
    cpu_percent: Some(25),
};
const NOTHING: GroupLimits = GroupLimits {
    memory_bytes: None,
    cpu_percent: None,
};
/// 一记下就过期。
const EXPIRES_AT_ONCE: Duration = Duration::ZERO;
/// 测试跑完之前到不了。
const NEVER_IN_THIS_TEST: Duration = Duration::from_secs(3600);

fn usable() -> Verdict {
    Ok(GroupSupport {
        systemd_run: PathBuf::from("/fake/systemd-run"),
        systemctl: PathBuf::from("/fake/systemctl"),
        manager_cgroup: PathBuf::from("/fake/cgroup/manager"),
        runtime_dir: OsString::from("/fake/runtime"),
        cpu: true,
        oom_kill: true,
        literal_flag: true,
    })
}

/// 数着被调了几次的假探测。
fn counted(
    calls: &Cell<usize>,
    verdict: Verdict,
) -> impl FnOnce() -> std::future::Ready<Verdict> + '_ {
    move || {
        calls.set(calls.get() + 1);
        std::future::ready(verdict)
    }
}

#[tokio::test]
async fn gate_probes_once_and_remembers_the_answer() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    for _ in 0..3 {
        let scope = gate.scope_with(counted(&calls, usable()), BOTH, &[]).await;
        assert!(scope.is_some());
    }
    assert_eq!(calls.get(), 1);
}

#[tokio::test]
async fn refusal_is_remembered_too_and_the_call_goes_unscoped() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    for _ in 0..3 {
        let refused = Err(REASON_MEMORY_NOT_DELEGATED);
        assert_eq!(
            gate.scope_with(counted(&calls, refused), BOTH, &[]).await,
            None
        );
    }
    assert_eq!(calls.get(), 1);
}

#[tokio::test]
async fn invalidate_makes_the_next_call_probe_again() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    assert!(gate
        .scope_with(counted(&calls, usable()), BOTH, &[])
        .await
        .is_some());
    gate.invalidate();
    let refused = Err(REASON_MEMORY_NOT_DELEGATED);
    assert_eq!(
        gate.scope_with(counted(&calls, refused), BOTH, &[]).await,
        None
    );
    assert_eq!(calls.get(), 2);
}

#[tokio::test]
async fn settled_answer_replaces_a_remembered_refusal_without_probing() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    gate.settle(Err(REASON_MEMORY_NOT_DELEGATED));
    gate.settle(usable());
    let never = Err(REASON_MEMORY_NOT_DELEGATED);
    assert!(gate
        .scope_with(counted(&calls, never), BOTH, &[])
        .await
        .is_some());
    assert_eq!(calls.get(), 0);
}

#[tokio::test]
async fn call_whose_variable_has_a_reserved_name_goes_unscoped_without_probing() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    let env = [(
        OsString::from("INVOCATION_ID"),
        OsString::from("caller-value"),
    )];
    assert_eq!(
        gate.scope_with(counted(&calls, usable()), BOTH, &env).await,
        None
    );
    assert_eq!(calls.get(), 0);
}

#[tokio::test]
async fn call_with_nothing_to_limit_does_not_probe() {
    let (gate, calls) = (GroupGate::new(), Cell::new(0));
    assert_eq!(
        gate.scope_with(counted(&calls, usable()), NOTHING, &[])
            .await,
        None
    );
    assert_eq!(calls.get(), 0);
}

#[test]
fn gate_used_by_the_execution_paths_has_the_time_limit() {
    assert_eq!(GroupGate::new().refusal_ttl, REFUSAL_TTL);
    assert!(REFUSAL_TTL > Duration::ZERO);
}

#[tokio::test]
async fn expired_refusal_is_probed_again_and_a_usable_answer_takes_over() {
    let (gate, calls) = (
        GroupGate::remembering_refusals_for(EXPIRES_AT_ONCE),
        Cell::new(0),
    );
    let timed_out = Err(REASON_PROBE_TIMEOUT);
    assert_eq!(
        gate.scope_with(counted(&calls, timed_out), CPU_ONLY, &[])
            .await,
        None
    );
    assert!(gate
        .scope_with(counted(&calls, usable()), CPU_ONLY, &[])
        .await
        .is_some());
    assert_eq!(calls.get(), 2);
}

#[tokio::test]
async fn expired_refusal_that_is_refused_again_stays_unscoped() {
    let (gate, calls) = (
        GroupGate::remembering_refusals_for(EXPIRES_AT_ONCE),
        Cell::new(0),
    );
    for _ in 0..3 {
        let refused = Err(REASON_MEMORY_NOT_DELEGATED);
        assert_eq!(
            gate.scope_with(counted(&calls, refused), CPU_ONLY, &[])
                .await,
            None
        );
    }
    assert_eq!(calls.get(), 3);
}

#[tokio::test]
async fn refusal_inside_its_time_is_not_probed_again() {
    let (gate, calls) = (
        GroupGate::remembering_refusals_for(NEVER_IN_THIS_TEST),
        Cell::new(0),
    );
    for _ in 0..3 {
        let timed_out = Err(REASON_PROBE_TIMEOUT);
        assert_eq!(
            gate.scope_with(counted(&calls, timed_out), CPU_ONLY, &[])
                .await,
            None
        );
    }
    assert_eq!(calls.get(), 1);
}

#[tokio::test]
async fn usable_answer_never_expires() {
    let (gate, calls) = (
        GroupGate::remembering_refusals_for(EXPIRES_AT_ONCE),
        Cell::new(0),
    );
    for _ in 0..3 {
        assert!(gate
            .scope_with(counted(&calls, usable()), CPU_ONLY, &[])
            .await
            .is_some());
    }
    assert_eq!(calls.get(), 1);
}

#[tokio::test]
async fn refusal_written_back_by_the_status_query_expires_like_a_probed_one() {
    let (gate, calls) = (
        GroupGate::remembering_refusals_for(EXPIRES_AT_ONCE),
        Cell::new(0),
    );
    gate.settle(Err(REASON_MEMORY_NOT_DELEGATED));
    assert!(!gate.is_settled());
    assert!(gate
        .scope_with(counted(&calls, usable()), CPU_ONLY, &[])
        .await
        .is_some());
    assert_eq!(calls.get(), 1);
    assert!(gate.is_settled());
}
