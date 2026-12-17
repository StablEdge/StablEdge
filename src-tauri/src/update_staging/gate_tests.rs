//! 后台下载这一侧和退出安装闸门（第二档）接在一起之后的行为：登记和作废跟着走，
//! 同一个安装包在「重启并更新」和「退出时静默安装」两条路上只启动一次。

use std::cell::RefCell;
use std::io;
use std::path::{Path, PathBuf};

use crate::crash::ExitReason;
use crate::update_exit_install::{Outcome, Skip, StagedInstaller};

use super::cache;
use super::tests::exit_gate;
use super::{StagedPackage, StagingError, UpdateStaging};

const VERSION: &str = "0.4.6";
const INSTALLER_BYTES: &[u8] = b"MZ fake installer payload";
const FAKE_PID: u32 = 4242;
const SPAWN_REFUSED: &str = "spawn refused";

fn store(dir: &Path) -> StagedPackage {
    let file_name = cache::installer_file_name(VERSION).expect("valid version");
    cache::store_with(
        &mut false,
        dir,
        &file_name,
        VERSION.to_owned(),
        INSTALLER_BYTES,
    )
    .expect("store installer")
}

fn must_not_spawn(_installer: &Path) -> io::Result<u32> {
    panic!("installer must not be launched in this case");
}

fn spawn_ok(_installer: &Path) -> io::Result<u32> {
    Ok(FAKE_PID)
}

fn spawn_refused(_installer: &Path) -> io::Result<u32> {
    Err(io::Error::other(SPAWN_REFUSED))
}

#[test]
fn exit_gate_follows_the_staged_record() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    assert_eq!(gate.staged(), None);

    let package = store(dir.path());
    staging.record_staged(package.clone());
    assert_eq!(
        gate.staged(),
        Some(StagedInstaller {
            version: package.version.clone(),
            path: package.path.clone(),
            sha256: package.sha256.clone(),
        })
    );

    staging.clear_staged();
    assert_eq!(gate.staged(), None);
}

/// 界面登记了允许退出时安装，但安装包还没落盘：登记本身成功，退出时什么都不装；
/// 落盘之后再退出，装的就是登记的那一份。
#[test]
fn armed_exit_installs_nothing_until_the_package_is_staged() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    gate.set_armed(Some(VERSION));

    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UserExit), must_not_spawn),
        Outcome::Skipped(Skip::NothingStaged)
    );

    let package = store(dir.path());
    staging.record_staged(package.clone());
    let launched: RefCell<Option<PathBuf>> = RefCell::new(None);
    let outcome = gate.run_staged_with(Some(ExitReason::UserExit), |installer: &Path| {
        *launched.borrow_mut() = Some(installer.to_path_buf());
        Ok(FAKE_PID)
    });

    assert_eq!(outcome, Outcome::Launched { pid: FAKE_PID });
    assert_eq!(launched.into_inner(), Some(package.path));
}

/// 文件对不上哈希时登记作废，闸门那一份跟着作废，退出时不装。
#[test]
fn a_discarded_package_is_not_installed_on_exit() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    gate.set_armed(Some(VERSION));
    let package = store(dir.path());
    staging.record_staged(package.clone());
    std::fs::write(&package.path, b"MZ tampered").expect("tamper");

    crate::runtime::block_on(async {
        assert_eq!(staging.intact_staged(VERSION).await, None);
    });

    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UserExit), must_not_spawn),
        Outcome::Skipped(Skip::NothingStaged)
    );
}

/// 「重启并更新」启动了安装包：随后的退出不再装第二次，就算退出原因被记成了用户退出。
#[test]
fn restart_install_keeps_the_exit_install_from_running() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    gate.set_armed(Some(VERSION));
    let package = store(dir.path());
    staging.record_staged(package.clone());

    assert_eq!(
        staging.launch_claimed(&package, spawn_ok),
        Ok(Some(FAKE_PID))
    );

    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UpdateRestart), must_not_spawn),
        Outcome::Skipped(Skip::NotUserExit)
    );
    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UserExit), must_not_spawn),
        Outcome::Skipped(Skip::AlreadyLaunched)
    );
}

/// 安装包没启动成：报错，两边的「已启动」都放开，用户可以重试，退出时静默安装也照常。
#[test]
fn a_failed_restart_launch_releases_both_sides() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    gate.set_armed(Some(VERSION));
    let package = store(dir.path());
    staging.record_staged(package.clone());

    crate::runtime::block_on(async {
        let claimed = staging.claim_for_install(VERSION).await;
        assert_eq!(claimed, Ok(Some(package.clone())));
        assert_eq!(
            staging.launch_claimed(&package, spawn_refused),
            Err(StagingError::Launch(SPAWN_REFUSED.to_owned()))
        );

        // 再点一次「重启并更新」：安装包还能交出来，也还能启动。
        let retried = staging.claim_for_install(VERSION).await;
        assert_eq!(retried, Ok(Some(package.clone())));
    });
    // 这次不重试而是直接退出：闸门没有停在「已启动」，照常静默安装。
    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UserExit), spawn_ok),
        Outcome::Launched { pid: FAKE_PID }
    );
}

/// 退出时静默安装已经把安装包交给了安装器：「重启并更新」不再启动第二次。
#[test]
fn restart_install_yields_once_the_exit_install_has_launched() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gate = exit_gate();
    let staging = UpdateStaging::new(gate);
    gate.set_armed(Some(VERSION));
    let package = store(dir.path());
    staging.record_staged(package.clone());
    assert_eq!(
        gate.run_staged_with(Some(ExitReason::UserExit), spawn_ok),
        Outcome::Launched { pid: FAKE_PID }
    );

    assert_eq!(staging.launch_claimed(&package, must_not_spawn), Ok(None));
}
