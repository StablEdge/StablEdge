use std::path::Path;
use std::time::Duration;

use super::super::linux_test_support::{FakeLauncher, PROBE_USABLE};
use super::super::SandboxError;
use super::{
    log_safe_code, parse_report, run_probe, ProbeGate, ProbeReport, CODE_UNRECOGNIZED,
    PROBE_TIMEOUT, REASON_EXIT_MISMATCH, REASON_PROTO_TOO_OLD, REASON_REPORT_MISSING,
    REQUIRED_LAUNCHER_PROTO,
};

const RUN_UNUSED: &str = "exit 0";
/// 探测超时用例的时限：假启动器会一直睡，等这么久就够判定。
const SHORT_PROBE_TIMEOUT: Duration = Duration::from_millis(300);
/// 整个超时用例的上限：远小于假启动器睡的时间，说明没有等它自己结束。
const TEST_DEADLINE: Duration = Duration::from_secs(20);

#[test]
fn report_usable_yes_is_usable() {
    let report = parse_report("launcher_version=0.4.5\nproto=3\nusable=yes\nbwrap=present\n");
    assert_eq!(
        report,
        ProbeReport {
            reported: true,
            usable: true,
            reason: None,
            proto: 3,
        }
    );
}

#[test]
fn report_without_proto_line_counts_as_generation_zero() {
    let report = parse_report("launcher_version=0.4.5\nusable=yes\n");
    assert!(report.reported);
    assert_eq!(report.proto, 0);
}

#[test]
fn proto_must_be_plain_digits() {
    for value in [
        "",
        "+1",
        "-1",
        "1x",
        " 1",
        "1.0",
        "0x1",
        "99999999999999999999",
    ] {
        let text = format!("proto={value}\nusable=yes\n");
        assert_eq!(parse_report(&text).proto, 0, "值 {value:?}");
    }
    assert_eq!(parse_report("protocol=7\nusable=yes\n").proto, 0);
}

#[test]
fn report_with_reason_is_not_usable() {
    let report = parse_report("usable=no\nreason=SBX_USERNS_APPARMOR\n");
    assert!(!report.usable);
    assert_eq!(report.reason, Some("SBX_USERNS_APPARMOR"));
}

#[test]
fn report_without_usable_key_is_not_usable() {
    assert!(!parse_report("").usable);
    assert!(!parse_report("bwrap=present\n").usable);
    assert!(!parse_report("proto=1\nbwrap=present\n").reported);
}

#[test]
fn report_keys_must_match_whole_key() {
    assert!(!parse_report("usable_later=yes\n").usable);
    assert!(!parse_report("not_usable=yes\n").usable);
    assert!(!parse_report("usable=yes please\n").usable);
    assert!(!parse_report("usable=YES\n").usable);
}

#[test]
fn log_safe_code_keeps_well_formed_codes() {
    assert_eq!(log_safe_code("SBX_USERNS_APPARMOR"), "SBX_USERNS_APPARMOR");
    assert_eq!(log_safe_code("PROBE_TIMEOUT"), "PROBE_TIMEOUT");
}

#[test]
fn log_safe_code_replaces_anything_else() {
    assert_eq!(log_safe_code(""), CODE_UNRECOGNIZED);
    assert_eq!(log_safe_code("sbx_lower"), CODE_UNRECOGNIZED);
    assert_eq!(log_safe_code("SBX CODE"), CODE_UNRECOGNIZED);
    assert_eq!(log_safe_code("SBX\nINJECTED"), CODE_UNRECOGNIZED);
    assert_eq!(log_safe_code(&"A".repeat(200)), CODE_UNRECOGNIZED);
}

#[tokio::test]
async fn usable_result_is_remembered() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_UNUSED);
    let gate = ProbeGate::new();
    assert!(gate.ensure_usable(&launcher.path()).await.is_ok());
    assert!(gate.ensure_usable(&launcher.path()).await.is_ok());
    assert_eq!(launcher.probe_count(), 1);
}

#[tokio::test]
async fn invalidate_forces_a_new_probe() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_UNUSED);
    let gate = ProbeGate::new();
    assert!(gate.ensure_usable(&launcher.path()).await.is_ok());
    gate.invalidate();
    assert!(gate.ensure_usable(&launcher.path()).await.is_ok());
    assert_eq!(launcher.probe_count(), 2);
}

#[tokio::test]
async fn unusable_result_is_probed_again_next_time() {
    let launcher = FakeLauncher::new(
        "echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1",
        RUN_UNUSED,
    );
    let gate = ProbeGate::new();
    for _ in 0..2 {
        let result = gate.ensure_usable(&launcher.path()).await;
        assert!(matches!(result, Err(SandboxError::Unavailable)));
    }
    assert_eq!(launcher.probe_count(), 2);
}

#[tokio::test]
async fn usable_report_with_failing_exit_is_unavailable() {
    let probe = "echo proto=$proto; echo usable=yes; exit 1";
    let launcher = FakeLauncher::new(probe, RUN_UNUSED);
    let reason = run_probe(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(reason, Err(REASON_EXIT_MISMATCH.to_owned()));
    let result = ProbeGate::new().ensure_usable(&launcher.path()).await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}

/// 加 `proto` 之前的启动器：自检过了、退出码也是 0，但它不认宿主每次都带的参数。
#[tokio::test]
async fn launcher_that_reports_no_proto_is_unavailable() {
    let launcher = FakeLauncher::new("echo usable=yes; exit 0", RUN_UNUSED);
    let reason = run_probe(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(reason, Err(REASON_PROTO_TOO_OLD.to_owned()));
    let gate = ProbeGate::new();
    for _ in 0..2 {
        let result = gate.ensure_usable(&launcher.path()).await;
        assert!(matches!(result, Err(SandboxError::Unavailable)));
    }
    // 不可用的结论不记：用户重装软件包换了启动器之后，不用重启应用。
    assert_eq!(launcher.probe_count(), 3);
}

#[tokio::test]
async fn launcher_with_lower_proto_is_unavailable() {
    let lower = REQUIRED_LAUNCHER_PROTO - 1;
    let probe = format!("echo proto={lower}; echo usable=yes; exit 0");
    let launcher = FakeLauncher::new(&probe, RUN_UNUSED);
    let reason = run_probe(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(reason, Err(REASON_PROTO_TOO_OLD.to_owned()));
}

/// 启动器比宿主新（包升级了、应用还没重启）：照常用，启动器不删参数、不改已有参数的意思。
#[tokio::test]
async fn launcher_with_higher_proto_is_usable() {
    let higher = REQUIRED_LAUNCHER_PROTO + 1;
    let probe = format!("echo proto={higher}; echo usable=yes; exit 0");
    let launcher = FakeLauncher::new(&probe, RUN_UNUSED);
    assert_eq!(run_probe(&launcher.path(), PROBE_TIMEOUT).await, Ok(()));
    assert!(ProbeGate::new()
        .ensure_usable(&launcher.path())
        .await
        .is_ok());
}

/// 旧启动器报的原因排在后面：先要换启动器。
#[tokio::test]
async fn old_launcher_outranks_the_reason_it_reports() {
    let probe = "echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1";
    let launcher = FakeLauncher::new(probe, RUN_UNUSED);
    let reason = run_probe(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(reason, Err(REASON_PROTO_TOO_OLD.to_owned()));
}

#[tokio::test]
async fn zero_exit_without_report_is_unavailable() {
    let launcher = FakeLauncher::new("exit 0", RUN_UNUSED);
    // 没出报告时说不上代数，原因仍是「没有报告」。
    let reason = run_probe(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(reason, Err(REASON_REPORT_MISSING.to_owned()));
    let result = ProbeGate::new().ensure_usable(&launcher.path()).await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}

#[tokio::test]
async fn probe_that_cannot_run_is_unavailable() {
    let missing = Path::new("/nonexistent/stabledge-sandbox");
    let result = ProbeGate::new().ensure_usable(missing).await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}

#[tokio::test]
async fn probe_that_hangs_is_unavailable() {
    let launcher = FakeLauncher::new("exec sleep 300", RUN_UNUSED);
    let gate = ProbeGate::with_timeout(SHORT_PROBE_TIMEOUT);
    let result = tokio::time::timeout(TEST_DEADLINE, gate.ensure_usable(&launcher.path()))
        .await
        .expect("探测超时后应当立刻返回");
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}
