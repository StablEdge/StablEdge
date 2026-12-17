use std::cell::RefCell;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::constants::INSTALLER_ARGS;
use super::*;

const VERSION: &str = "0.4.6";
const OTHER_VERSION: &str = "0.4.7";
const PAYLOAD: &[u8] = b"installer bytes";
const FAKE_PID: u32 = 4242;
/// SHA-256("abc")，FIPS 180-2 里的标准样例。
const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

fn staged_file(bytes: &[u8]) -> (tempfile::NamedTempFile, StagedInstaller) {
    let mut file = tempfile::NamedTempFile::new().expect("create temp file");
    file.write_all(bytes).expect("write temp file");
    file.flush().expect("flush temp file");
    let staged = StagedInstaller {
        version: VERSION.to_owned(),
        path: file.path().to_path_buf(),
        sha256: format!("{:x}", Sha256::digest(bytes)),
    };
    (file, staged)
}

fn armed_gate() -> ExitInstallGate {
    let gate = ExitInstallGate::new();
    gate.arm(VERSION);
    gate
}

fn must_not_spawn(_installer: &Path) -> io::Result<u32> {
    panic!("installer must not be launched in this case");
}

fn spawn_ok(_installer: &Path) -> io::Result<u32> {
    Ok(FAKE_PID)
}

#[test]
fn launches_the_staged_file_on_user_exit() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = armed_gate();
    let launched: RefCell<Option<PathBuf>> = RefCell::new(None);

    let outcome = gate.run_with(
        Some(ExitReason::UserExit),
        Some(&staged),
        |installer: &Path| {
            *launched.borrow_mut() = Some(installer.to_path_buf());
            Ok(FAKE_PID)
        },
    );

    assert_eq!(outcome, Outcome::Launched { pid: FAKE_PID });
    assert_eq!(launched.into_inner(), Some(staged.path.clone()));
}

#[test]
fn tray_exit_counts_as_user_exit() {
    let (_file, staged) = staged_file(PAYLOAD);
    let outcome = armed_gate().run_with(Some(ExitReason::TrayExit), Some(&staged), spawn_ok);
    assert_eq!(outcome, Outcome::Launched { pid: FAKE_PID });
}

#[test]
fn the_same_package_is_launched_only_once() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = armed_gate();
    let first = gate.run_with(Some(ExitReason::UserExit), Some(&staged), spawn_ok);
    assert_eq!(first, Outcome::Launched { pid: FAKE_PID });

    let second = gate.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(second, Outcome::Skipped(Skip::AlreadyLaunched));
}

#[test]
fn does_nothing_when_another_path_already_launched_it() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = armed_gate();
    gate.mark_launched();
    let outcome = gate.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(outcome, Outcome::Skipped(Skip::AlreadyLaunched));
}

#[test]
fn launched_is_granted_once_until_released() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = armed_gate();
    assert!(gate.mark_launched());
    assert!(!gate.mark_launched());

    // 占住之后没启动成、放开了：退出时照常安装。
    gate.unmark_launched();
    let outcome = gate.run_with(Some(ExitReason::UserExit), Some(&staged), spawn_ok);
    assert_eq!(outcome, Outcome::Launched { pid: FAKE_PID });
    // 退出时已经启动过：别的路径再占就占不到了。
    assert!(!gate.mark_launched());
}

#[test]
fn does_nothing_unless_armed() {
    let (_file, staged) = staged_file(PAYLOAD);
    let never_armed = ExitInstallGate::new();
    assert_eq!(
        never_armed.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn),
        Outcome::Skipped(Skip::NotArmed)
    );

    let disarmed = armed_gate();
    disarmed.disarm();
    assert_eq!(
        disarmed.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn),
        Outcome::Skipped(Skip::NotArmed)
    );
}

#[test]
fn set_armed_with_a_version_arms_and_without_one_disarms() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = ExitInstallGate::new();

    gate.set_armed(Some(VERSION));
    assert_eq!(
        gate.check(Some(ExitReason::UserExit), Some(&staged)),
        Ok(&staged)
    );

    for cleared in [None, Some(""), Some("  ")] {
        gate.set_armed(Some(VERSION));
        gate.set_armed(cleared);
        assert_eq!(
            gate.check(Some(ExitReason::UserExit), Some(&staged)),
            Err(Skip::NotArmed),
            "cleared with {cleared:?}"
        );
    }
}

#[test]
fn arming_again_replaces_the_previous_version() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = ExitInstallGate::new();
    gate.set_armed(Some(VERSION));
    gate.set_armed(Some(OTHER_VERSION));
    assert_eq!(
        gate.check(Some(ExitReason::UserExit), Some(&staged)),
        Err(Skip::VersionMismatch)
    );
}

#[test]
fn only_user_initiated_exits_trigger() {
    let (_file, staged) = staged_file(PAYLOAD);
    let reasons = [
        None,
        Some(ExitReason::Normal),
        Some(ExitReason::Relaunch),
        Some(ExitReason::UpdateRestart),
        Some(ExitReason::Panic),
    ];
    for reason in reasons {
        let outcome = armed_gate().run_with(reason, Some(&staged), must_not_spawn);
        assert_eq!(
            outcome,
            Outcome::Skipped(Skip::NotUserExit),
            "reason {reason:?}"
        );
    }
}

#[test]
fn does_nothing_without_a_staged_package() {
    let outcome = armed_gate().run_with(Some(ExitReason::UserExit), None, must_not_spawn);
    assert_eq!(outcome, Outcome::Skipped(Skip::NothingStaged));
}

#[test]
fn does_nothing_when_armed_for_a_different_version() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = ExitInstallGate::new();
    gate.arm(OTHER_VERSION);
    let outcome = gate.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(outcome, Outcome::Skipped(Skip::VersionMismatch));
}

#[test]
fn does_nothing_when_the_file_changed_after_staging() {
    let (_file, mut staged) = staged_file(PAYLOAD);
    staged.sha256 = format!("{:x}", Sha256::digest(b"some other bytes"));
    let gate = armed_gate();
    let outcome = gate.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(outcome, Outcome::Skipped(Skip::HashMismatch));

    // 没启动过内核，所以不占「只启动一次」的名额。
    staged.sha256 = format!("{:x}", Sha256::digest(PAYLOAD));
    let retry = gate.run_with(Some(ExitReason::UserExit), Some(&staged), spawn_ok);
    assert_eq!(retry, Outcome::Launched { pid: FAKE_PID });
}

#[test]
fn does_nothing_when_the_file_is_gone() {
    let dir = tempfile::tempdir().expect("create temp dir");
    let staged = StagedInstaller {
        version: VERSION.to_owned(),
        path: dir.path().join("missing-installer.exe"),
        sha256: ABC_SHA256.to_owned(),
    };
    let outcome = armed_gate().run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(outcome, Outcome::Skipped(Skip::FileUnreadable));
}

#[test]
fn a_failed_launch_is_reported_and_not_retried_in_this_process() {
    let (_file, staged) = staged_file(PAYLOAD);
    let gate = armed_gate();
    let failed = gate.run_with(
        Some(ExitReason::UserExit),
        Some(&staged),
        |_installer: &Path| Err(io::Error::other("spawn refused")),
    );
    assert_eq!(failed, Outcome::LaunchFailed);

    let again = gate.run_with(Some(ExitReason::UserExit), Some(&staged), must_not_spawn);
    assert_eq!(again, Outcome::Skipped(Skip::AlreadyLaunched));
}

#[test]
fn recorded_hash_is_compared_case_insensitively() {
    let (_file, mut staged) = staged_file(PAYLOAD);
    staged.sha256 = staged.sha256.to_uppercase();
    let outcome = armed_gate().run_with(Some(ExitReason::UserExit), Some(&staged), spawn_ok);
    assert_eq!(outcome, Outcome::Launched { pid: FAKE_PID });
}

#[test]
fn sha256_hex_matches_the_standard_vector() {
    let (file, _staged) = staged_file(b"abc");
    assert_eq!(
        verify::sha256_hex(file.path()).expect("hash temp file"),
        ABC_SHA256
    );
}

#[test]
fn installer_runs_silently_as_an_update_and_never_relaunches_the_app() {
    assert!(INSTALLER_ARGS.contains(&"/S"));
    assert!(INSTALLER_ARGS.contains(&"/UPDATE"));
    assert!(!INSTALLER_ARGS.contains(&"/R"));
    assert!(!INSTALLER_ARGS.contains(&"/P"));
}
