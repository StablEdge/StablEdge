use std::path::Path;

use super::super::linux::execute_with;
use super::super::linux_probe::{ProbeGate, REASON_PROTO_TOO_OLD};
use super::super::linux_status::REASON_LAUNCHER_MISSING;
use super::super::linux_test_support::{CallFixture, FakeLauncher, PROBE_USABLE};
use super::super::SandboxError;
use super::{current, forget, record_launcher_missing_for_test, RefusalSlot, REPORTABLE_REASONS};

const RUN_UNUSED: &str = "exit 0";
const REASON_APPARMOR: &str = "SBX_USERNS_APPARMOR";
/// 写法合规、但不在单子上的码：启动器以后新增的原因就是这个样子。
const REASON_NOT_LISTED: &str = "SBX_SOMETHING_NEW";
const MISSING_LAUNCHER: &str = "/nonexistent/stabledge-sandbox";
/// 启动器 `probe.rs` 里原因码常量那几行的行首，和「可用」时的值。
const LAUNCHER_REASON_LINE_PREFIX: &str = "pub const REASON_";
const LAUNCHER_REASON_OK: &str = "OK";
const LAUNCHER_REASON_COUNT: usize = 7;
const LAUNCHER_PROBE_SOURCE: &str = include_str!("../../../sandbox-launcher/src/probe.rs");
const PYTHON_HINTS_SOURCE: &str =
    include_str!("../../../../python/app/tools/skill_script_platform_hints.py");
/// 进程共用的那个槽，走正式入口的别的用例也会碰；多试几次，有一次对上就算。
const SHARED_SLOT_ATTEMPTS: usize = 200;

fn probe_reporting(reason: &str) -> String {
    format!("echo proto=$proto; echo usable=no; echo reason={reason}; exit 1")
}

#[test]
fn new_slot_is_empty() {
    assert_eq!(RefusalSlot::new().get(), None);
}

#[test]
fn every_listed_code_is_kept_as_is() {
    let slot = RefusalSlot::new();
    for code in REPORTABLE_REASONS {
        slot.record(code);
        assert_eq!(slot.get(), Some(code));
    }
    slot.clear();
    assert_eq!(slot.get(), None);
}

#[test]
fn code_outside_the_list_is_not_kept_and_drops_the_earlier_one() {
    let slot = RefusalSlot::new();
    for outside in [REASON_NOT_LISTED, "UNRECOGNIZED", "/home/someone/notes", ""] {
        slot.record(REASON_APPARMOR);
        slot.record(outside);
        assert_eq!(slot.get(), None, "{outside:?} 不在单子上，不该记下来");
    }
}

#[tokio::test]
async fn failed_probe_leaves_its_reason() {
    let launcher = FakeLauncher::new(&probe_reporting(REASON_APPARMOR), RUN_UNUSED);
    let gate = ProbeGate::new();
    let result = gate.ensure_usable(&launcher.path()).await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
    assert_eq!(gate.refusal().get(), Some(REASON_APPARMOR));
}

#[tokio::test]
async fn reason_from_the_launcher_outside_the_list_is_not_kept() {
    for reported in [REASON_NOT_LISTED, "/home/someone/notes"] {
        let launcher = FakeLauncher::new(&probe_reporting(reported), RUN_UNUSED);
        let gate = ProbeGate::new();
        let result = gate.ensure_usable(&launcher.path()).await;
        assert!(matches!(result, Err(SandboxError::Unavailable)));
        assert_eq!(gate.refusal().get(), None, "{reported:?} 不该到外面去");
    }
}

/// 加 `proto` 之前的启动器：记下的是宿主这一侧的码。
#[tokio::test]
async fn old_launcher_leaves_the_proto_reason() {
    let launcher = FakeLauncher::new("echo usable=yes; exit 0", RUN_UNUSED);
    let gate = ProbeGate::new();
    assert!(gate.ensure_usable(&launcher.path()).await.is_err());
    assert_eq!(gate.refusal().get(), Some(REASON_PROTO_TOO_OLD));
}

#[tokio::test]
async fn passing_probe_clears_the_reason() {
    let broken = FakeLauncher::new(&probe_reporting(REASON_APPARMOR), RUN_UNUSED);
    let fixed = FakeLauncher::new(PROBE_USABLE, RUN_UNUSED);
    let gate = ProbeGate::new();
    assert!(gate.ensure_usable(&broken.path()).await.is_err());
    assert_eq!(gate.refusal().get(), Some(REASON_APPARMOR));

    assert!(gate.ensure_usable(&fixed.path()).await.is_ok());
    assert_eq!(gate.refusal().get(), None);

    // 结论已经记成可用、不再探测的那条路也要清。
    gate.refusal().record(REASON_LAUNCHER_MISSING);
    assert!(gate.ensure_usable(&fixed.path()).await.is_ok());
    assert_eq!(gate.refusal().get(), None);
    assert_eq!(fixed.probe_count(), 1);
}

#[tokio::test]
async fn missing_launcher_leaves_its_reason() {
    let call = CallFixture::new();
    let gate = ProbeGate::new();
    let result = execute_with(
        Path::new(MISSING_LAUNCHER),
        &gate,
        call.command(),
        &call.policy,
    )
    .await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
    assert_eq!(gate.refusal().get(), Some(REASON_LAUNCHER_MISSING));
}

/// 探测过了、启动器执行时自己报错：对外也是「沙箱不可用」，但不能把更早记下的原因安到它头上。
#[tokio::test]
async fn launcher_failure_after_a_good_probe_leaves_no_reason() {
    let launcher = FakeLauncher::new(
        PROBE_USABLE,
        "echo 'stabledge-sandbox: SBX_SHM_DIR_INVALID: not usable' >&2; exit 125",
    );
    let call = CallFixture::new();
    let gate = ProbeGate::new();
    gate.refusal().record(REASON_APPARMOR);
    let result = execute_with(&launcher.path(), &gate, call.command(), &call.policy).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert_eq!(gate.refusal().get(), None);
}

/// 启动器 `probe` 能报的原因都在单子上。启动器加了新原因而这里没跟上时，这条会红。
#[test]
fn list_covers_every_reason_the_launcher_can_report() {
    let reported: Vec<&str> = LAUNCHER_PROBE_SOURCE
        .lines()
        .filter(|line| line.starts_with(LAUNCHER_REASON_LINE_PREFIX))
        .filter_map(|line| line.split('"').nth(1))
        .filter(|code| *code != LAUNCHER_REASON_OK)
        .collect();
    assert_eq!(reported.len(), LAUNCHER_REASON_COUNT, "{reported:?}");
    for code in reported {
        assert!(REPORTABLE_REASONS.contains(&code), "{code} 不在单子上");
    }
}

/// 单子上的每个码，Sidecar 那张表里都有一句（按 `"码":` 的写法找）。
#[test]
fn python_table_has_a_sentence_for_every_listed_code() {
    for code in REPORTABLE_REASONS {
        let key = format!("\"{code}\":");
        assert!(
            PYTHON_HINTS_SOURCE.contains(&key),
            "{code} 在 Python 表里没有"
        );
    }
}

#[test]
fn process_wide_slot_is_written_then_forgotten() {
    let seen = (0..SHARED_SLOT_ATTEMPTS).any(|_| {
        record_launcher_missing_for_test();
        let written = current() == Some(REASON_LAUNCHER_MISSING);
        forget();
        written && current().is_none()
    });
    assert!(seen);
}
