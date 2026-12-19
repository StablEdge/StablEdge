use std::path::Path;
use std::time::Duration;

use tempfile::TempDir;

use super::super::linux_apparmor_check::ProfilePaths;
use super::super::linux_probe::{
    CODE_UNRECOGNIZED, PROBE_TIMEOUT, REASON_PROTO_TOO_OLD, REASON_TIMEOUT,
};
use super::super::linux_test_support::{FakeLauncher, PROBE_USABLE};
use super::super::status::{
    AppArmorProfileAdvice, GroupLimitsReport, SandboxStatus, SandboxSystemSupport,
};
use super::{query_with, REASON_LAUNCHER_MISSING};

const PROBE_APPARMOR: &str =
    "echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1";
const PROBE_LANDLOCK: &str =
    "echo proto=$proto; echo usable=no; echo reason=SBX_LANDLOCK_UNAVAILABLE; exit 1";
const PROBE_MALFORMED_REASON: &str =
    "echo proto=$proto; echo usable=no; echo 'reason=<b>not a code</b>'; exit 1";
/// 加 `proto` 这一行之前的启动器：自检过了，但不报代数。
const PROBE_OLD_USABLE: &str = "echo usable=yes; exit 0";
/// 旧启动器，同时又被 AppArmor 拦着。
const PROBE_OLD_APPARMOR: &str = "echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1";
/// `exec`：让被结束的就是 sleep 本身，不留下它继续睡。
const PROBE_HANGS: &str = "exec sleep 30";
const SHORT_PROBE_TIMEOUT: Duration = Duration::from_millis(200);

/// 四个配置路径都指向一个空的临时目录：什么都没装。
fn empty_profile_paths() -> (TempDir, ProfilePaths) {
    let root = tempfile::tempdir().expect("tempdir");
    let paths = ProfilePaths {
        profile: root.path().join("profile"),
        disable_link: root.path().join("disable-link"),
        packaged: root.path().join("packaged"),
        saved_packaged: root.path().join("profile.dpkg-dist"),
    };
    (root, paths)
}

/// 整组上限那一段由外面探好了给进来（`linux_cgroup_report.rs`），这里给固定的。
fn group_limits(reason: Option<&str>) -> GroupLimitsReport {
    GroupLimitsReport {
        memory_enforced: false,
        cpu_enforced: reason.is_none(),
        reason: reason.map(str::to_owned),
    }
}

async fn query(launcher: &Path, timeout: Duration) -> SandboxStatus {
    let (_root, paths) = empty_profile_paths();
    let system = SandboxSystemSupport::Unverified;
    query_with(launcher, timeout, &paths, system, group_limits(None)).await
}

#[tokio::test]
async fn usable_probe_reports_usable_without_reason() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(
        status,
        SandboxStatus {
            usable: true,
            reason: None,
            system: SandboxSystemSupport::Unverified,
            apparmor: None,
            group_limits: Some(group_limits(None)),
        }
    );
}

/// 整组上限给不出不算沙箱不可用：那一段原样带出去，`usable` 和 `reason` 不受它影响。
#[tokio::test]
async fn group_limits_are_passed_through_and_do_not_decide_usable() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "exit 0");
    let (_root, paths) = empty_profile_paths();
    let system = SandboxSystemSupport::Unverified;
    let refused = group_limits(Some("CGROUP_MEMORY_NOT_DELEGATED"));
    let status = query_with(
        &launcher.path(),
        PROBE_TIMEOUT,
        &paths,
        system,
        refused.clone(),
    )
    .await;
    assert!(status.usable);
    assert_eq!(status.reason, None);
    assert_eq!(status.group_limits, Some(refused));
}

/// 反过来，沙箱不可用时那一段照样带（启动器不在也带）。
#[tokio::test]
async fn group_limits_are_reported_even_when_the_sandbox_is_unusable() {
    let dir = tempfile::tempdir().expect("tempdir");
    let status = query(&dir.path().join("absent"), PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.group_limits, Some(group_limits(None)));
}

#[tokio::test]
async fn every_query_probes_again() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "exit 0");
    query(&launcher.path(), PROBE_TIMEOUT).await;
    query(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(launcher.probe_count(), 2);
}

#[tokio::test]
async fn missing_launcher_is_reported_without_probing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let status = query(&dir.path().join("absent"), PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some(REASON_LAUNCHER_MISSING));
    assert_eq!(status.apparmor, None);
}

#[tokio::test]
async fn apparmor_reason_adds_the_profile_report() {
    let launcher = FakeLauncher::new(PROBE_APPARMOR, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some("SBX_USERNS_APPARMOR"));
    let report = status.apparmor.expect("profile report");
    // 四个路径都是空的，包里那份也不在：没有东西可装。
    assert_eq!(report.advice, AppArmorProfileAdvice::ReinstallPackage);
}

#[tokio::test]
async fn launcher_older_than_the_host_is_reported_as_unusable() {
    let launcher = FakeLauncher::new(PROBE_OLD_USABLE, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some(REASON_PROTO_TOO_OLD));
    assert_eq!(status.apparmor, None);
}

#[tokio::test]
async fn old_launcher_is_named_before_what_it_reports() {
    // 先要换启动器：换之前按 AppArmor 的指引修好了也还是用不了。
    let launcher = FakeLauncher::new(PROBE_OLD_APPARMOR, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(status.reason.as_deref(), Some(REASON_PROTO_TOO_OLD));
    assert_eq!(status.apparmor, None);
}

#[tokio::test]
async fn other_reasons_carry_no_profile_report() {
    let launcher = FakeLauncher::new(PROBE_LANDLOCK, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert_eq!(status.reason.as_deref(), Some("SBX_LANDLOCK_UNAVAILABLE"));
    assert_eq!(status.apparmor, None);
}

#[tokio::test]
async fn malformed_reason_is_not_passed_on() {
    let launcher = FakeLauncher::new(PROBE_MALFORMED_REASON, "exit 0");
    let status = query(&launcher.path(), PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some(CODE_UNRECOGNIZED));
}

#[tokio::test]
async fn hanging_probe_is_reported_as_timeout() {
    let launcher = FakeLauncher::new(PROBE_HANGS, "exit 0");
    let status = query(&launcher.path(), SHORT_PROBE_TIMEOUT).await;
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some(REASON_TIMEOUT));
}

#[tokio::test]
async fn system_judgement_is_passed_through() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "exit 0");
    let (_root, paths) = empty_profile_paths();
    let system = SandboxSystemSupport::Verified;
    let limits = group_limits(None);
    let status = query_with(&launcher.path(), PROBE_TIMEOUT, &paths, system, limits).await;
    assert_eq!(status.system, SandboxSystemSupport::Verified);
}

#[tokio::test]
async fn usable_and_reason_always_agree() {
    let usable = FakeLauncher::new(PROBE_USABLE, "exit 0");
    let blocked = FakeLauncher::new(PROBE_LANDLOCK, "exit 0");
    for launcher in [&usable, &blocked] {
        let status = query(&launcher.path(), PROBE_TIMEOUT).await;
        assert_eq!(status.usable, status.reason.is_none());
    }
}

#[test]
fn missing_launcher_serializes_with_stable_names() {
    let status = SandboxStatus {
        usable: false,
        reason: Some(REASON_LAUNCHER_MISSING.to_owned()),
        system: SandboxSystemSupport::Unverified,
        apparmor: None,
        group_limits: Some(group_limits(Some("CGROUP_SYSTEMD_RUN_MISSING"))),
    };
    assert_eq!(
        serde_json::to_value(status).expect("serialize"),
        serde_json::json!({
            "usable": false,
            "reason": "LAUNCHER_MISSING",
            "system": "unverified",
            "apparmor": null,
            "groupLimits": {
                "memoryEnforced": false,
                "cpuEnforced": false,
                "reason": "CGROUP_SYSTEMD_RUN_MISSING",
            },
        })
    );
}
