//! 转发器的宿主一侧（`connect_with(launcher)`，GUI 壳协议 §1.1 第 1 条）：
//!
//! - 先读桥文件，用一条短连接发 `hello` 确认宿主活着（协议版本被拒也算活着，让壳自己的 `hello`
//!   拿到那条拒绝）；活着就直接用，不拉起。
//! - 不活才拉起，**一个转发器最多拉一次**。多个转发器同时拉时靠桥文件旁的拉起锁串行：建成锁文件的
//!   那个拉，别的只等桥。建不了锁（数据目录还没建之类）就照常拉，宿主锁、图形版单实例锁兜底。
//! - 等桥沿用终端客户端的 `HOST_START_TIMEOUT`、`HOST_POLL_INTERVAL`；拉起的宿主因为别的宿主拿着
//!   锁退出（`Locked`）时接着等，不再拉。
//! - 确认可用后给壳单开一条连接。
//!
//! 这里的出错说明只进转发器日志（stderr），壳看到的是 `APP_SERVER_HOST_UNAVAILABLE` 的文案。

use std::fs::{self, OpenOptions};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::time::{Duration, Instant};

use zeroize::Zeroizing;

use super::relay::HostLink;
use crate::bridge::{
    poll_spawned, read_bridge_file, try_connect, EarlyExit, CONNECT_TIMEOUT, HOST_POLL_INTERVAL,
    HOST_START_TIMEOUT,
};
use crate::handshake::Failure;

/// 拉起锁：桥文件旁边的一个空文件。
const SPAWN_LOCK_FILE: &str = "app-server-spawn.lock";
/// 日志里的出错说明。
const NO_SPAWN_DETAIL: &str = "bridge not reachable and spawning is off";
const TIMEOUT_DETAIL: &str = "timed out waiting for the bridge";
const NO_BRIDGE_FILE_DETAIL: &str = "bridge file missing or unreadable";

/// 拉起一次的结果：`Some(child)` 时等桥期间顺带看它是不是一起来就退了。
pub(crate) type LaunchResult = Result<Option<Child>, String>;

/// 等宿主的节奏（单测换成短的）。
#[derive(Clone, Copy, Debug)]
pub(crate) struct Timing {
    pub(crate) start_timeout: Duration,
    pub(crate) poll: Duration,
}

impl Timing {
    pub(crate) const REAL: Self = Self {
        start_timeout: HOST_START_TIMEOUT,
        poll: HOST_POLL_INTERVAL,
    };
}

/// `launch` 收桥文件路径和连不上时的那份桥文件内容（拉起前只删还是那一份的旧桥文件）。
pub(crate) struct BridgeHost<L> {
    path: PathBuf,
    launch: Option<L>,
    launched: bool,
    timing: Timing,
}

impl<L> BridgeHost<L>
where
    L: FnMut(&Path, Option<&[u8]>) -> LaunchResult,
{
    /// `launch` 为 `None` 时连不上就报错，不拉起（`--no-spawn`）。
    pub(crate) fn new(path: PathBuf, launch: Option<L>, timing: Timing) -> Self {
        Self {
            path,
            launch,
            launched: false,
            timing,
        }
    }

    fn ensure_alive(&mut self) -> Result<(), String> {
        let snapshot = fs::read(&self.path).ok();
        if alive(&self.path) {
            return Ok(());
        }
        let Some(launch) = self.launch.as_mut() else {
            return Err(NO_SPAWN_DETAIL.to_owned());
        };
        let deadline = Instant::now() + self.timing.start_timeout;
        let mut child = None;
        let mut held = None;
        loop {
            if !self.launched {
                if let Some(lock) = SpawnLock::acquire(&self.path, self.timing.start_timeout) {
                    // 拿到锁再看一眼：别的转发器可能刚拉起宿主、放了锁。
                    if alive(&self.path) {
                        return Ok(());
                    }
                    self.launched = true;
                    held = Some(lock);
                    child = launch(&self.path, snapshot.as_deref())?;
                }
            }
            if let EarlyExit::Stop(message) = poll_spawned(&mut child) {
                return Err(message);
            }
            if Instant::now() >= deadline {
                return Err(TIMEOUT_DETAIL.to_owned());
            }
            std::thread::sleep(self.timing.poll);
            if alive(&self.path) {
                drop(held);
                return Ok(());
            }
        }
    }
}

impl<L> HostLink for BridgeHost<L>
where
    L: FnMut(&Path, Option<&[u8]>) -> LaunchResult,
{
    fn open(&mut self) -> Result<(TcpStream, Zeroizing<String>), String> {
        self.ensure_alive()?;
        let file = read_bridge_file(&self.path).ok_or_else(|| NO_BRIDGE_FILE_DETAIL.to_owned())?;
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, file.port));
        let token = Zeroizing::new(file.token);
        let stream =
            TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|e| e.to_string())?;
        Ok((stream, token))
    }
}

/// 宿主活着：短连接握手成功，或者明确拒了协议版本。
fn alive(path: &Path) -> bool {
    !matches!(try_connect(path), Err(Failure::Retry(_)))
}

/// 拉起锁；放掉（drop）时删锁文件。`path` 为 `None` 是没建成锁、照常拉起的那种。
struct SpawnLock {
    path: Option<PathBuf>,
}

impl SpawnLock {
    /// 建锁文件。已经有人拿着就返回 `None`（只等桥）；锁文件比 `stale_after` 还旧，当它是拉起方
    /// 崩了留下的，删掉重建。
    fn acquire(bridge: &Path, stale_after: Duration) -> Option<Self> {
        let path = bridge.with_file_name(SPAWN_LOCK_FILE);
        match create(&path) {
            Ok(()) => Some(Self { path: Some(path) }),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if !is_stale(&path, stale_after) {
                    return None;
                }
                let _ = fs::remove_file(&path);
                create(&path).ok().map(|()| Self { path: Some(path) })
            }
            Err(_) => Some(Self { path: None }),
        }
    }
}

impl Drop for SpawnLock {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn create(path: &Path) -> io::Result<()> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map(drop)
}

fn is_stale(path: &Path, stale_after: Duration) -> bool {
    let age = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok());
    match age {
        Some(age) => age >= stale_after,
        None => true,
    }
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
