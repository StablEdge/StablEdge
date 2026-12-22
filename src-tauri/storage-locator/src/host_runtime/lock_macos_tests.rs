//! macOS 宿主锁语义（mac 分支，§63）：与 `lock_windows_tests.rs` 同一组断言——互斥、探测不占锁、
//! 锁着也能读正文、重试、子进程不继承描述符。

use std::process::{Command, Stdio};
use std::time::Duration;

use super::super::{
    host_lock_path, probe_shared, read_host_lock_body, HostKind, HostLockInfo, LockBody, LockProbe,
    HOST_LOCK_FILE,
};
use super::*;

/// 子进程要活得比「放锁 → 再拿」这段久。
const CHILD_PROGRAM: &str = "/bin/sleep";
const CHILD_ARGS: &[&str] = &["2"];
/// 另一线程拿着锁多久后放掉（短于重试总时长）。
const HOLD_BRIEFLY: Duration = Duration::from_millis(50);
const RETRY_INTERVAL: Duration = Duration::from_millis(100);
const RETRY_ATTEMPTS: u32 = 5;
const PID: u32 = 7;
const SCHEMA: u32 = 68;

fn lock_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join(HOST_LOCK_FILE)
}

#[test]
fn second_acquire_fails_while_held_and_succeeds_after_drop() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let held = HostLock::try_acquire(&path)
        .unwrap()
        .expect("first acquire");
    assert!(HostLock::try_acquire(&path).unwrap().is_none());
    drop(held);
    assert!(HostLock::try_acquire(&path).unwrap().is_some());
}

#[test]
fn probe_sees_the_holder_and_does_not_keep_the_lock() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    assert!(!probe_host_lock(&path).unwrap());
    let held = HostLock::try_acquire(&path)
        .unwrap()
        .expect("acquire after probe");
    assert!(probe_host_lock(&path).unwrap());
    drop(held);
    assert!(!probe_host_lock(&path).unwrap());
}

#[test]
fn body_is_readable_while_the_lock_is_held() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let mut held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    assert_eq!(read_host_lock_body(&path), LockBody::Unknown);
    let info = HostLockInfo {
        pid: PID,
        kind: HostKind::Gui,
        schema: SCHEMA,
    };
    held.write_info(&info).unwrap();
    assert_eq!(read_host_lock_body(&path), LockBody::Known(info));
    let shorter = HostLockInfo { pid: 1, ..info };
    held.write_info(&shorter).unwrap();
    assert_eq!(read_host_lock_body(&path), LockBody::Known(shorter));
}

#[test]
fn acquire_retries_until_the_holder_lets_go() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    let releaser = std::thread::spawn(move || {
        std::thread::sleep(HOLD_BRIEFLY);
        drop(held);
    });
    let lock = HostLock::acquire(&path, RETRY_ATTEMPTS, RETRY_INTERVAL).unwrap();
    releaser.join().unwrap();
    assert!(lock.is_some());
}

#[test]
fn acquire_gives_up_after_the_attempts() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let _held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    assert!(HostLock::acquire(&path, RETRY_ATTEMPTS, Duration::ZERO)
        .unwrap()
        .is_none());
}

#[test]
fn child_processes_do_not_inherit_the_lock() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    let mut child = Command::new(CHILD_PROGRAM)
        .args(CHILD_ARGS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn child");
    drop(held);
    let again = HostLock::try_acquire(&path).unwrap();
    let _ = child.kill();
    let _ = child.wait();
    assert!(again.is_some(), "子进程不该替父进程拿着锁");
}

#[test]
fn shared_probe_reports_missing_without_creating_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested").join(HOST_LOCK_FILE);
    assert_eq!(probe_shared(&path).unwrap(), LockProbe::Missing);
    assert!(!path.exists(), "只看不建");
    assert!(!path.parent().unwrap().exists(), "目录也不建");
}

#[test]
fn shared_probe_sees_free_and_held() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    let held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    assert_eq!(probe_shared(&path).unwrap(), LockProbe::Held);
    drop(held);
    assert_eq!(probe_shared(&path).unwrap(), LockProbe::Free);
    // 探测不占锁：探完还能拿到。
    assert!(HostLock::try_acquire(&path).unwrap().is_some());
}

#[test]
fn missing_parent_directories_are_created() {
    let dir = tempfile::tempdir().unwrap();
    let bridge = dir.path().join("nested").join(super::super::BRIDGE_FILE);
    let path = host_lock_path(&bridge);
    let held = HostLock::try_acquire(&path).unwrap().expect("acquire");
    assert_eq!(held.path(), path.as_path());
    assert!(path.exists());
}

/// 跨进程：另一个进程拿着锁时本进程拿不到、探测看得到；它退出后内核放锁。
#[test]
fn another_process_holding_the_lock_is_seen_and_released_on_exit() {
    let dir = tempfile::tempdir().unwrap();
    let path = lock_path(&dir);
    std::fs::write(&path, b"").unwrap();
    // /usr/bin/lockf 不是 flock；用 perl 的 flock(LOCK_EX) 拿住 2 秒（macOS 自带 perl）。
    let script = "$| = 1; open(my $f, '<', $ARGV[0]) or die; flock($f, 2) or die; print \"locked\\n\"; sleep 2;";
    let mut child = Command::new("/usr/bin/perl")
        .args(["-e", script])
        .arg(&path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn perl");
    let mut line = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(child.stdout.take().unwrap()),
        &mut line,
    )
    .unwrap();
    assert_eq!(line.trim(), "locked");
    assert_eq!(probe_shared(&path).unwrap(), LockProbe::Held);
    assert!(HostLock::try_acquire(&path).unwrap().is_none());
    child.wait().unwrap();
    assert_eq!(probe_shared(&path).unwrap(), LockProbe::Free);
    assert!(HostLock::try_acquire(&path).unwrap().is_some());
}
