//! 桥文件 / 宿主锁位置的三种覆盖情况，与锁文件正文的往返、空文件、写到一半。

use super::*;

const SYSTEM_ROOT: &str = "system-root";
const E2E_BASE: &str = "e2e-base";
const BRIDGE_OVERRIDE: &str = "custom/dir/bridge.json";
const PID: u32 = 4242;
const SCHEMA: u32 = 68;

fn system_root() -> PathBuf {
    PathBuf::from(SYSTEM_ROOT)
}

#[test]
fn bridge_override_wins_over_everything() {
    let bridge = resolve_bridge_file(
        Some(OsString::from(BRIDGE_OVERRIDE)),
        Some(OsString::from(E2E_BASE)),
        system_root(),
    );
    assert_eq!(bridge, PathBuf::from(BRIDGE_OVERRIDE));
    assert_eq!(
        host_lock_path(&bridge),
        Path::new("custom/dir").join(HOST_LOCK_FILE)
    );
}

#[test]
fn e2e_base_puts_the_bridge_under_its_data_dir() {
    let bridge = resolve_bridge_file(None, Some(OsString::from(E2E_BASE)), system_root());
    let dir = Path::new(E2E_BASE).join(crate::layout::DATA_DIR_NAME);
    assert_eq!(bridge, dir.join(BRIDGE_FILE));
    assert_eq!(host_lock_path(&bridge), dir.join(HOST_LOCK_FILE));
}

#[test]
fn default_is_the_system_data_root() {
    let bridge = resolve_bridge_file(None, None, system_root());
    assert_eq!(bridge, system_root().join(BRIDGE_FILE));
    assert_eq!(host_lock_path(&bridge), system_root().join(HOST_LOCK_FILE));
}

#[test]
fn lock_info_round_trips_for_both_kinds() {
    for kind in [HostKind::Gui, HostKind::Host] {
        let info = HostLockInfo {
            pid: PID,
            kind,
            schema: SCHEMA,
        };
        assert_eq!(LockBody::parse(&info.render()), LockBody::Known(info));
    }
}

#[test]
fn lock_info_is_one_item_per_line() {
    let info = HostLockInfo {
        pid: PID,
        kind: HostKind::Gui,
        schema: SCHEMA,
    };
    assert_eq!(info.render(), format!("{PID}\ngui\n{SCHEMA}\n"));
}

#[test]
fn empty_body_is_unknown() {
    assert_eq!(LockBody::parse(""), LockBody::Unknown);
}

#[test]
fn half_written_bodies_are_unknown() {
    let full = HostLockInfo {
        pid: PID,
        kind: HostKind::Host,
        schema: SCHEMA,
    }
    .render();
    for cut in 1..full.len() {
        assert_eq!(LockBody::parse(&full[..cut]), LockBody::Unknown, "{cut}");
    }
}

#[test]
fn unreadable_bodies_are_unknown() {
    for body in [
        "abc\ngui\n1\n",
        "1\ndesktop\n1\n",
        "1\ngui\nx\n",
        "1\ngui\n1\nextra\n",
    ] {
        assert_eq!(LockBody::parse(body), LockBody::Unknown, "{body:?}");
    }
}

#[test]
fn a_missing_lock_file_reads_as_unknown_and_is_not_created() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(HOST_LOCK_FILE);
    assert_eq!(read_host_lock_body(&path), LockBody::Unknown);
    assert!(!path.exists());
    std::fs::write(
        &path,
        HostLockInfo {
            pid: PID,
            kind: HostKind::Host,
            schema: SCHEMA,
        }
        .render(),
    )
    .unwrap();
    assert!(
        matches!(read_host_lock_body(&path), LockBody::Known(info) if info.kind == HostKind::Host)
    );
}

/// 终端宿主退出码三个各不相同，也不撞 sidecar 的 78（`SIDECAR_AUTH_TOKEN_MISSING`）。
#[test]
fn host_exit_codes_are_distinct() {
    let codes = [
        HOST_EXIT_LOCKED,
        HOST_EXIT_SCHEMA_NEWER,
        HOST_EXIT_SANDBOX_UNREGISTERED,
    ];
    assert_eq!(codes, [75, 76, 77]);
}

#[test]
fn windows_line_endings_are_tolerated() {
    assert_eq!(
        LockBody::parse(&format!("{PID}\r\nhost\r\n{SCHEMA}\r\n")),
        LockBody::Known(HostLockInfo {
            pid: PID,
            kind: HostKind::Host,
            schema: SCHEMA,
        })
    );
}
