use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::super::relay::HostLink;
use super::super::test_support::{temp_dir, FakeHost, HelloReply, TOKEN};
use super::{BridgeHost, LaunchResult, SpawnLock, Timing, SPAWN_LOCK_FILE};
use crate::protocol::BRIDGE_FILE;

const FAST: Timing = Timing {
    start_timeout: Duration::from_secs(10),
    poll: Duration::from_millis(50),
};

type NoLaunch = fn(&Path, Option<&[u8]>) -> LaunchResult;

/// 数次数的假 launcher：`bring_up` 时过一会儿起假宿主、写桥文件。
fn counting(
    count: &Arc<AtomicUsize>,
    bring_up: bool,
) -> impl FnMut(&Path, Option<&[u8]>) -> LaunchResult + Send + 'static {
    let count = Arc::clone(count);
    move |bridge, _| {
        count.fetch_add(1, Ordering::SeqCst);
        if bring_up {
            let dir = bridge.parent().expect("dir").to_owned();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                // 假宿主的监听线程自己拿着端口，句柄丢了也照样应答。
                FakeHost::start(HelloReply::Accept, None).write_bridge_file(&dir);
            });
        }
        Ok(None)
    }
}

#[test]
fn live_host_is_used_without_launching() {
    let dir = temp_dir("live");
    let host = FakeHost::start(HelloReply::Accept, None);
    let path = host.write_bridge_file(&dir);
    let count = Arc::new(AtomicUsize::new(0));
    let mut link = BridgeHost::new(path, Some(counting(&count, false)), FAST);
    let (_, token) = link.open().expect("open");
    assert_eq!(token.as_str(), TOKEN);
    assert_eq!(count.load(Ordering::SeqCst), 0);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn two_forwarders_launch_the_host_once() {
    let dir = temp_dir("two");
    let path = dir.join(BRIDGE_FILE);
    let count = Arc::new(AtomicUsize::new(0));
    let forwarders: Vec<_> = (0..2)
        .map(|_| {
            let mut link = BridgeHost::new(path.clone(), Some(counting(&count, true)), FAST);
            std::thread::spawn(move || link.open().map(|_| ()))
        })
        .collect();
    for forwarder in forwarders {
        forwarder.join().expect("join").expect("open");
    }
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(!dir.join(SPAWN_LOCK_FILE).exists(), "拉起锁用完要删");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn launcher_runs_at_most_once_per_forwarder() {
    let dir = temp_dir("once");
    let count = Arc::new(AtomicUsize::new(0));
    let timing = Timing {
        start_timeout: Duration::from_millis(300),
        ..FAST
    };
    let mut link = BridgeHost::new(dir.join(BRIDGE_FILE), Some(counting(&count, false)), timing);
    assert!(link.open().is_err());
    // 令牌被拒后的重试会再 open 一次：不能再拉一个宿主。
    assert!(link.open().is_err());
    assert_eq!(count.load(Ordering::SeqCst), 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn no_spawn_fails_without_waiting() {
    let dir = temp_dir("nospawn");
    let mut link = BridgeHost::new(dir.join(BRIDGE_FILE), None::<NoLaunch>, FAST);
    let started = std::time::Instant::now();
    assert!(link.open().is_err());
    assert!(started.elapsed() < FAST.start_timeout);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn spawn_lock_is_exclusive_until_stale() {
    let dir = temp_dir("lock");
    let bridge = dir.join(BRIDGE_FILE);
    let long = Duration::from_secs(3600);
    let held = SpawnLock::acquire(&bridge, long).expect("first");
    assert!(SpawnLock::acquire(&bridge, long).is_none());
    // 拉起方崩了留下的旧锁：过了时限就接过来。
    let taken = SpawnLock::acquire(&bridge, Duration::ZERO).expect("stale");
    drop(held);
    drop(taken);
    assert!(!dir.join(SPAWN_LOCK_FILE).exists());
    let _ = std::fs::remove_dir_all(dir);
}
