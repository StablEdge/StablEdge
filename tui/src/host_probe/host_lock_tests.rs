use std::path::PathBuf;

use stabledge_storage_locator::{HostLockInfo, BRIDGE_FILE};

use super::*;

/// 本测试专用的目录（每个测试一个名字，互不干扰）；先清掉上次留下的。
fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("stabledge-tui-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn info(kind: HostKind) -> HostLockInfo {
    HostLockInfo {
        pid: 4242,
        kind,
        schema: 7,
    }
}

/// `STABLEDGE_TUI_BRIDGE` 指到的桥文件在一个没有锁文件的目录里：按没有宿主处理，
/// 不报锁错误，也不替宿主在那里建出锁文件。
#[test]
fn a_bridge_override_without_a_lock_file_means_no_host() {
    let dir = scratch_dir("lock-missing");
    let bridge = dir.join("custom").join(BRIDGE_FILE);
    std::fs::create_dir_all(bridge.parent().unwrap()).unwrap();
    std::fs::write(&bridge, "{}").unwrap();
    let lock = host_lock_path(&bridge);

    assert_eq!(lock.parent(), bridge.parent());
    assert_eq!(lock_state(&lock), LockState::Missing);
    assert!(!lock_state(&lock).held());
    assert_eq!(held_text(&lock), None);
    assert!(!lock.exists(), "只看不建");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_lock_file_nobody_holds_is_free() {
    let dir = scratch_dir("lock-free");
    let lock = host_lock_path(&dir.join(BRIDGE_FILE));
    std::fs::write(&lock, info(HostKind::Host).render()).unwrap();

    assert_eq!(lock_state(&lock), LockState::Free);
    assert_eq!(held_text(&lock), None);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 宿主拿着锁时看得见，正文也读得到；放掉以后又看不见。
#[cfg(any(windows, target_os = "linux"))]
#[test]
fn a_held_lock_is_seen_with_its_body() {
    use stabledge_storage_locator::HostLock;

    let dir = scratch_dir("lock-held");
    let lock = host_lock_path(&dir.join(BRIDGE_FILE));
    let mut held = HostLock::try_acquire(&lock)
        .unwrap()
        .expect("没人跟本测试抢");
    held.write_info(&info(HostKind::Gui)).unwrap();

    assert_eq!(
        lock_state(&lock),
        LockState::Held(LockBody::Known(info(HostKind::Gui)))
    );
    assert_eq!(held_text(&lock), Some(t(LOCKED_GUI_KEY)));
    drop(held);
    assert_eq!(lock_state(&lock), LockState::Free);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 探测出错（权限等）不算有宿主：单实例互斥量照样兜底。
#[test]
fn a_probe_error_counts_as_free() {
    let lock = std::env::temp_dir().join("stabledge-tui-lock-probe-error-never-created");
    let denied = io::Error::from(io::ErrorKind::PermissionDenied);
    assert_eq!(from_probe(Err(denied), &lock), LockState::Free);
    assert_eq!(from_probe(Ok(LockProbe::Free), &lock), LockState::Free);
    assert_eq!(
        from_probe(Ok(LockProbe::Missing), &lock),
        LockState::Missing
    );
    assert_eq!(
        from_probe(Ok(LockProbe::Held), &lock),
        LockState::Held(LockBody::Unknown)
    );
    assert!(!lock.exists(), "只看不建");
}

#[test]
fn the_wording_follows_the_kind_in_the_lock() {
    assert_eq!(
        locked_text(LockBody::Known(info(HostKind::Gui))),
        t(LOCKED_GUI_KEY)
    );
    assert_eq!(
        locked_text(LockBody::Known(info(HostKind::Host))),
        t(LOCKED_KEY)
    );
    assert_eq!(locked_text(LockBody::Unknown), t(LOCKED_KEY));
    assert_ne!(t(LOCKED_GUI_KEY), t(LOCKED_KEY));
}
