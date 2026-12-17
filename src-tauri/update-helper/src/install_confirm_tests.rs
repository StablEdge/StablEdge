//! 安装并确认：等空闲、装、装完再查一次，按查到的下结论。「安装」是假的，只记下被调用的参数；
//! 两种包的升级计划在 install_tests.rs。

use std::path::PathBuf;

use super::tests::{deb_plan, rpm_plan, EXIT_OK};
use super::*;
use crate::constants::{DETAIL_MAX_CHARS, DPKG_QUERY, RPM};
use crate::test_support::{FakeSystem, InstallCall, TempDir};

/// 跑一次：`after` 是装完再查时 dpkg-query 的回应。
fn run_deb(system: &FakeSystem, scratch: &TempDir, after: &str) -> Result<Report, Failure> {
    system.reply(DPKG_QUERY, EXIT_OK, after);
    let package: PathBuf = scratch.path().join("package.deb");
    install_and_confirm(system, &deb_plan(), &package, scratch.path())
}

#[test]
fn success_runs_the_command_once_and_reports_nothing_else() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    let report = run_deb(&system, &scratch, "install ok installed\t0.4.5-2").expect("应当有结论");
    assert_eq!(report, Report::success());
    let package = scratch.path().join("package.deb");
    let expected = install_command(PkgKind::Deb, &package);
    let calls = system.installs.borrow();
    let [call]: &[InstallCall; 1] = calls.as_slice().try_into().expect("应当正好装一次");
    assert_eq!(call.program, expected.program);
    assert_eq!(call.args, expected.args);
    assert_eq!(
        call.extra_env,
        vec![("DEBIAN_FRONTEND".to_owned(), "noninteractive".to_owned())]
    );
}

#[test]
fn busy_package_manager_means_no_install_and_no_query() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    system.lock_held_for_checks.set(u64::MAX);
    let package = scratch.path().join("package.deb");
    let failure =
        install_and_confirm(&system, &deb_plan(), &package, scratch.path()).expect_err("应当放弃");
    assert_eq!(failure.outcome, Outcome::PkgManagerBusy);
    assert!(system.installs.borrow().is_empty());
    assert!(system.queries.borrow().is_empty());
}

#[test]
fn exit_zero_with_the_old_version_still_there_is_a_failed_install() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    *system.install_output.borrow_mut() = b"nothing to do\n".to_vec();
    let report = run_deb(&system, &scratch, "install ok installed\t0.4.5-1").expect("应当有结论");
    assert_eq!(report.outcome, Outcome::InstallFailed);
    assert_eq!(report.detail, "nothing to do");
}

#[test]
fn nonzero_exit_with_the_new_version_in_place_is_a_success_with_detail() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    system.install_exit_ok.set(false);
    *system.install_output.borrow_mut() = b"E: hook failed\n".to_vec();
    let report = run_deb(&system, &scratch, "install ok installed\t0.4.5-2").expect("应当有结论");
    assert_eq!(report.outcome, Outcome::Ok);
    assert_eq!(report.detail, "E: hook failed");
}

#[test]
fn anything_else_after_the_install_is_incomplete() {
    for (exit_ok, after) in [
        (false, "install ok half-configured\t0.4.5-2"),
        (true, "install ok half-configured\t0.4.5-2"),
        (false, "install ok unpacked\t0.4.5-2"),
        (false, "install ok half-installed\t0.4.5-1"),
        (true, "install ok installed\t0.4.5-3"),
    ] {
        let scratch = TempDir::new();
        let system = FakeSystem::new();
        system.install_exit_ok.set(exit_ok);
        let report = run_deb(&system, &scratch, after).expect("应当有结论");
        assert_eq!(report.outcome, Outcome::InstallIncomplete, "{after}");
    }
}

#[test]
fn rpm_scriptlet_failure_is_a_success_and_two_versions_are_incomplete() {
    let scratch = TempDir::new();
    let package = scratch.path().join("package.rpm");
    let system = FakeSystem::new();
    system.install_exit_ok.set(false);
    system.reply(RPM, EXIT_OK, "0.4.5\t2\n");
    let report =
        install_and_confirm(&system, &rpm_plan(), &package, scratch.path()).expect("应当有结论");
    assert_eq!(report.outcome, Outcome::Ok);

    let other_scratch = TempDir::new();
    let other = FakeSystem::new();
    other.install_exit_ok.set(false);
    other.reply(RPM, EXIT_OK, "0.4.5\t1\n0.4.5\t2\n");
    let report = install_and_confirm(&other, &rpm_plan(), &package, other_scratch.path())
        .expect("应当有结论");
    assert_eq!(report.outcome, Outcome::InstallIncomplete);
}

#[test]
fn detail_is_the_end_of_a_long_log() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    let mut output = vec![b'a'; 3 * DETAIL_MAX_CHARS];
    output.extend_from_slice(b"THE-END\n");
    *system.install_output.borrow_mut() = output;
    let report = run_deb(&system, &scratch, "install ok installed\t0.4.5-1").expect("应当有结论");
    assert_eq!(report.detail.len(), DETAIL_MAX_CHARS);
    assert!(report.detail.ends_with("aTHE-END"));
    // 日志读不了就当没有输出。
    assert!(read_log_tail(&scratch.path().join("missing.log")).is_empty());
}
