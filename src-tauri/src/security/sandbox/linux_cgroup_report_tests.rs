use std::ffi::OsString;
use std::future::ready;
use std::path::PathBuf;

use super::super::{
    GroupGate, GroupLimits, GroupSupport, Verdict, REASON_MEMORY_NOT_DELEGATED,
    REASON_SYSTEMD_RUN_MISSING,
};
use super::{refresh_with, report};
use crate::security::sandbox::status::GroupLimitsReport;

const CPU_ONLY: GroupLimits = GroupLimits {
    memory_bytes: None,
    cpu_percent: Some(25),
};

fn support(cpu: bool) -> GroupSupport {
    GroupSupport {
        systemd_run: PathBuf::from("/fake/systemd-run"),
        systemctl: PathBuf::from("/fake/systemctl"),
        manager_cgroup: PathBuf::from("/fake/cgroup/manager"),
        runtime_dir: OsString::from("/fake/runtime"),
        cpu,
        oom_kill: true,
        literal_flag: true,
    }
}

/// 不该被调到的探测。
async fn never_probed() -> Verdict {
    panic!("记住了结论就不该再探测");
}

#[test]
fn memory_is_reported_as_enforced_when_the_probe_passed() {
    assert_eq!(
        report(&Ok(support(true))),
        GroupLimitsReport {
            memory_enforced: true,
            cpu_enforced: true,
            reason: None,
        }
    );
}

#[test]
fn cpu_follows_whether_the_controller_is_delegated() {
    let report = report(&Ok(support(false)));
    assert!(report.memory_enforced);
    assert!(!report.cpu_enforced);
    assert_eq!(report.reason, None);
}

#[test]
fn refusal_reports_nothing_enforced_and_carries_the_reason() {
    assert_eq!(
        report(&Err(REASON_MEMORY_NOT_DELEGATED)),
        GroupLimitsReport {
            memory_enforced: false,
            cpu_enforced: false,
            reason: Some("CGROUP_MEMORY_NOT_DELEGATED".to_owned()),
        }
    );
}

/// 用户修好系统后去设置页看一眼：之前记住的「给不出」被换掉，后面的调用不用再探就带上整组上限。
#[tokio::test]
async fn refresh_writes_the_new_verdict_back_for_the_execution_paths() {
    let groups = GroupGate::new();
    groups.settle(Err(REASON_SYSTEMD_RUN_MISSING));
    let report = refresh_with(|| ready(Ok(support(true))), &groups).await;
    assert!(report.cpu_enforced);
    let scope = groups.scope_with(never_probed, CPU_ONLY, &[]).await;
    assert!(scope.is_some());
}

/// 反过来也一样：系统坏了以后看一眼状态，后面的调用不再带。
#[tokio::test]
async fn refresh_also_replaces_a_remembered_usable_verdict() {
    let groups = GroupGate::new();
    groups.settle(Ok(support(true)));
    let report = refresh_with(|| ready(Err(REASON_SYSTEMD_RUN_MISSING)), &groups).await;
    assert_eq!(report.reason.as_deref(), Some("CGROUP_SYSTEMD_RUN_MISSING"));
    let scope = groups.scope_with(never_probed, CPU_ONLY, &[]).await;
    assert_eq!(scope, None);
}
