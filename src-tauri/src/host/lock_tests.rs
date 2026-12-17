//! 图形版拿宿主锁：锁放在哪、记什么形态、等多久。锁本身的语义在 storage-locator 的单测里。

use super::*;
use crate::storage::data_root::{
    resolve, DataRoot, OverrideGate, CHANNEL_DEV, CHANNEL_RELEASE, E2E_MARKER_ON,
};
use crate::tui_bridge::bridge_file;
use stabledge_storage_locator::HOST_LOCK_FILE;

const PID: u32 = 9;
/// 既不是 dev 也不是 release 的渠道（内部版）。
const INTERNAL_CHANNEL: &str = "internal";

// 下面到 `headless_starts_still_record_gui` 为止测图形版专属的长等与形态，只在图形版里编。
#[cfg(feature = "gui")]
fn known(kind: HostKind) -> LockBody {
    LockBody::Known(HostLockInfo {
        pid: PID,
        kind,
        schema: USER_SCHEMA_VERSION,
    })
}

#[cfg(feature = "gui")]
fn long_wait() -> u32 {
    attempts_within(GUI_HOST_LOCK_MAX_WAIT, HOST_LOCK_RETRY_INTERVAL)
}

#[cfg(feature = "gui")]
#[test]
fn long_wait_covers_ten_seconds_of_retries() {
    let expected = GUI_HOST_LOCK_MAX_WAIT.as_millis() / HOST_LOCK_RETRY_INTERVAL.as_millis();
    assert_eq!(u128::from(long_wait()), expected);
}

#[cfg(feature = "gui")]
#[test]
fn previous_gui_waits_long() {
    assert_eq!(attempts_for(&known(HostKind::Gui), false), long_wait());
}

#[cfg(feature = "gui")]
#[test]
fn restart_waits_long_even_without_a_body() {
    assert_eq!(attempts_for(&LockBody::Unknown, true), long_wait());
    assert_eq!(attempts_for(&known(HostKind::Host), true), long_wait());
}

#[cfg(feature = "gui")]
#[test]
fn terminal_host_or_unknown_body_retries_briefly() {
    assert_eq!(
        attempts_for(&known(HostKind::Host), false),
        HOST_LOCK_RETRY_ATTEMPTS
    );
    assert_eq!(
        attempts_for(&LockBody::Unknown, false),
        HOST_LOCK_RETRY_ATTEMPTS
    );
}

#[cfg(feature = "gui")]
#[test]
fn attempts_never_drop_below_the_regular_retries() {
    assert_eq!(
        attempts_within(Duration::ZERO, HOST_LOCK_RETRY_INTERVAL),
        HOST_LOCK_RETRY_ATTEMPTS
    );
    assert_eq!(
        attempts_within(GUI_HOST_LOCK_MAX_WAIT, Duration::ZERO),
        u32::try_from(GUI_HOST_LOCK_MAX_WAIT.as_millis()).unwrap()
    );
}

#[cfg(feature = "gui")]
#[test]
fn only_relaunch_and_update_restart_count_as_restarts() {
    assert!(is_restart(ExitReason::Relaunch));
    assert!(is_restart(ExitReason::UpdateRestart));
    for other in [
        ExitReason::Normal,
        ExitReason::UserExit,
        ExitReason::TrayExit,
        ExitReason::Panic,
        ExitReason::Unclean,
    ] {
        assert!(!is_restart(other), "{other:?}");
    }
}

#[cfg(feature = "gui")]
#[test]
fn headless_starts_still_record_gui() {
    // `startup_kind` 不看 `--headless` / 终端版内嵌宿主：本二进制无论怎么启动都记 Gui，
    // `Host` 只留给第 2 步的 `stabledge-host`。
    assert_eq!(startup_kind(), HostKind::Gui);
}

#[test]
fn terminal_host_always_waits_the_long_window() {
    // `stabledge-host` 不看上一位是谁、是不是刚重启，一律等满 `GUI_HOST_LOCK_MAX_WAIT`。
    let expected = attempts_within(GUI_HOST_LOCK_MAX_WAIT, HOST_LOCK_RETRY_INTERVAL);
    assert_eq!(host_attempts(), expected);
    assert!(host_attempts() > HOST_LOCK_RETRY_ATTEMPTS);
}

#[test]
fn host_lock_sits_beside_the_bridge_file_the_host_writes() {
    let bridge = bridge_file::path();
    assert_eq!(lock_path(), bridge.with_file_name(HOST_LOCK_FILE));
    assert_eq!(lock_path().parent(), bridge.parent());
}

/// 宿主侧从数据根推桥文件和锁：与 [`lock_path`] / `bridge_file::path` 同一串函数。
fn lock_and_bridge_under(root: &DataRoot) -> (PathBuf, PathBuf) {
    let bridge = bridge_file::path_in(&root.config_dir);
    (host_lock_path(&bridge), bridge)
}

fn gate_of(
    debug_build: bool,
    channel: &'static str,
    marker: Option<&'static str>,
) -> OverrideGate<'static> {
    OverrideGate {
        debug_build,
        build_channel: Some(channel),
        e2e_marker: marker,
    }
}

#[test]
fn ignored_e2e_override_keeps_lock_beside_the_bridge_file() {
    let tmp = tempfile::tempdir().unwrap();
    let raw = Some(tmp.path().as_os_str());
    let system = DataRoot::system().config_dir;
    // 非 debug 构建（哪个渠道都一样）、release 渠道、非 dev 渠道且没带 e2e 标记：覆盖不生效。
    for gate in [
        gate_of(false, CHANNEL_DEV, Some(E2E_MARKER_ON)),
        gate_of(false, CHANNEL_RELEASE, Some(E2E_MARKER_ON)),
        gate_of(true, CHANNEL_RELEASE, Some(E2E_MARKER_ON)),
        gate_of(true, INTERNAL_CHANNEL, None),
    ] {
        let root = DataRoot::from_resolution(resolve(gate, raw)).unwrap();
        let (lock, bridge) = lock_and_bridge_under(&root);
        assert_eq!(lock.parent(), bridge.parent(), "{gate:?}");
        assert_eq!(lock.parent(), Some(system.as_path()), "{gate:?}");
        assert!(!lock.starts_with(tmp.path()), "{gate:?}");
    }
}

#[test]
fn accepted_e2e_override_moves_lock_with_the_bridge_file() {
    let tmp = tempfile::tempdir().unwrap();
    let raw = Some(tmp.path().as_os_str());
    let root = DataRoot::from_resolution(resolve(gate_of(true, CHANNEL_DEV, None), raw)).unwrap();
    let (lock, bridge) = lock_and_bridge_under(&root);
    assert_eq!(lock.parent(), bridge.parent());
    assert!(lock.starts_with(tmp.path()));
}
