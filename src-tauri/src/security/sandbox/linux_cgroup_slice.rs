//! 每次调用（每个长驻 Worker）自己的那一层 slice：scope 放在它里面，整组内存超没超限读它的计数文件
//! （为什么不读 scope 自己的，见 `linux_cgroup_oom.rs`）。
//!
//! # 名字
//!
//! `app-stabledge<进程号>t<启动时刻>x<序号>.slice`，scope 是同一个名字换成 `.scope`。
//!
//! - 以 `app-` 开头：systemd 按名字里的短横线分层，它的上一层就是每个用户管理器都有的 `app.slice`，
//!   不会多出一层常驻的空 slice（六个系统实测，跑完以后用户管理器里的 slice 和跑之前一样）。后面那一段
//!   所以不能再有短横线。
//! - 进程号加启动时刻是宿主自己的：宿主被强杀以后留下的，下次启动凭这两个数认出「建它的进程已经不在了」
//!   再清（`linux_cgroup_sweep.rs`）；另一个正在跑的本应用实例建的认得出来，不碰。启动时刻是
//!   `/proc/<进程号>/stat` 的第 22 项，防的是进程号被别的进程重新用上。
//!
//! # 一定要收
//!
//! scope 带 `--collect`，里面的进程都没了它自己消失；slice 不会，没人收就一直留着（实测放 30 秒还在，
//! 里面 0 个进程）。所以每条出口都要调 [`GroupSlice::release`]：`systemctl --user stop <slice>`，里面
//! 还有进程的话 systemd 一起结束。六个系统实测：里面已经没有进程时 450 次都成功、5～12 毫秒；里面还有
//! 进程时（脚本带三个子进程睡着，理 SIGTERM 的和全都不理的各试）30 次都成功，4～9 毫秒后整组没有进程，
//! 5～11 毫秒收完——systemd 发的 SIGTERM 先结束沙箱最外层那个进程，里面的跟着它一起没，脚本理不理
//! 都一样。它有时限；超时或失败只记日志，不改这次调用的结果，留下的由下次启动清，用户注销时用户管理器
//! 也会带走。

use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use super::{GroupSupport, ENV_RUNTIME_DIR};
use crate::security::sandbox::linux::LAUNCHER_CWD;

/// `systemctl` 的路径。和 `systemd-run` 一样只认这一个位置。
pub(super) const SYSTEMCTL_PATH: &str = "/usr/bin/systemctl";
/// 用户管理器下面放应用的那一层，每个用户管理器都有。
pub(super) const APP_SLICE: &str = "app.slice";
/// 名字以它开头，上一层才是 [`APP_SLICE`]。
const APP_PREFIX: &str = "app-";
/// 认「这是本应用起的」靠它。不含短横线。
const STEM_PREFIX: &str = "stabledge";
const SLICE_SUFFIX: &str = ".slice";
const SCOPE_SUFFIX: &str = ".scope";
const OWNER_STARTED_MARK: char = 't';
const OWNER_SEQUENCE_MARK: char = 'x';
const STOP_ARGS: [&str; 2] = ["--user", "stop"];
/// 收一次的时限。实测 5～12 毫秒（里面还有进程时 5～11 毫秒）；到点还没完就不等了。
const RELEASE_TIMEOUT: Duration = Duration::from_secs(5);
/// 没收掉时，等里面的进程自己走完最多等多久、隔多久看一次。实测主进程退出后 0.2 秒内都是 0 个。
const EMPTY_TIMEOUT: Duration = Duration::from_secs(2);
const EMPTY_POLL: Duration = Duration::from_millis(20);
const PROCS_FILE: &str = "cgroup.procs";
const PROC_ROOT: &str = "/proc";
const STAT_FILE: &str = "stat";
/// `stat` 里程序名（第 2 项）之后再数几项是启动时刻（第 22 项）：第 3 项算第 0 个。
const STAT_STARTED_AFTER_NAME: usize = 19;

/// 收 slice 没成时记进日志的码（只进日志，不是协议错误码）：起不来、退出码非 0、或者说成了但目录还在。
pub(super) const RELEASE_FAILED: &str = "CGROUP_SLICE_RELEASE_FAILED";
/// 到时限还没完。
pub(super) const RELEASE_TIMED_OUT: &str = "CGROUP_SLICE_RELEASE_TIMEOUT";

/// 建 slice 的那个宿主进程。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Owner {
    pub pid: u32,
    /// 取不到时是 0：下次启动只凭「这个进程号现在没有进程」认它不在了。
    pub started: u64,
}

impl Owner {
    /// 本进程。只算一次。
    fn this_process() -> Self {
        static THIS: OnceLock<Owner> = OnceLock::new();
        *THIS.get_or_init(|| {
            let pid = std::process::id();
            let started = process_started(Path::new(PROC_ROOT), pid).unwrap_or(0);
            Self { pid, started }
        })
    }

    /// slice 和 scope 共用的那一段名字。
    pub(super) fn stem(self, sequence: u64) -> String {
        let Self { pid, started } = self;
        format!("{STEM_PREFIX}{pid}{OWNER_STARTED_MARK}{started}{OWNER_SEQUENCE_MARK}{sequence}")
    }

    /// 从 slice 的名字认出是谁建的；不是这里起的名字就是 `None`。
    pub(super) fn of_slice(name: &str) -> Option<Self> {
        let stem = name.strip_prefix(APP_PREFIX)?.strip_suffix(SLICE_SUFFIX)?;
        let rest = stem.strip_prefix(STEM_PREFIX)?;
        let (pid, rest) = rest.split_once(OWNER_STARTED_MARK)?;
        let (started, sequence) = rest.split_once(OWNER_SEQUENCE_MARK)?;
        sequence.parse::<u64>().ok()?;
        Some(Self {
            pid: pid.parse().ok()?,
            started: started.parse().ok()?,
        })
    }

    /// 建它的进程还在不在（`proc_root` 正式是 `/proc`）。进程号上现在是另一个进程（启动时刻对不上）算不在。
    pub(super) fn alive(self, proc_root: &Path) -> bool {
        match process_started(proc_root, self.pid) {
            None => false,
            Some(started) => self.started == 0 || started == self.started,
        }
    }
}

/// 进程的启动时刻（开机以来的时钟滴答数）；没有这个进程、读不懂时是 `None`。
fn process_started(proc_root: &Path, pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(proc_root.join(pid.to_string()).join(STAT_FILE)).ok()?;
    // 第 2 项是括号括起来的程序名，里面可以有空格和括号：从最后一个右括号往后数。
    let (_, after_name) = stat.rsplit_once(')')?;
    after_name
        .split_ascii_whitespace()
        .nth(STAT_STARTED_AFTER_NAME)?
        .parse()
        .ok()
}

/// 给下一次调用起的名字（不带后缀）：本进程之内不重复。
pub(super) fn next_stem() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    Owner::this_process().stem(NEXT.fetch_add(1, Ordering::Relaxed))
}

/// scope 的单元名。
pub(super) fn scope_unit(stem: &str) -> String {
    format!("{stem}{SCOPE_SUFFIX}")
}

/// 一次调用的那层 slice：名字、cgroup 目录、拿什么收。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::security::sandbox) struct GroupSlice {
    name: String,
    directory: PathBuf,
    systemctl: PathBuf,
    runtime_dir: OsString,
}

impl GroupSlice {
    pub(super) fn new(support: &GroupSupport, stem: &str) -> Self {
        Self::named(
            &support.systemctl,
            &support.runtime_dir,
            &support.manager_cgroup,
            format!("{APP_PREFIX}{stem}{SLICE_SUFFIX}"),
        )
    }

    /// 已经有名字的（清残留时从目录名来）。`manager_cgroup` 是用户管理器的 cgroup 目录。
    pub(super) fn named(
        systemctl: &Path,
        runtime_dir: &OsStr,
        manager_cgroup: &Path,
        name: String,
    ) -> Self {
        Self {
            directory: manager_cgroup.join(APP_SLICE).join(&name),
            name,
            systemctl: systemctl.to_owned(),
            runtime_dir: runtime_dir.to_owned(),
        }
    }

    pub(super) fn name(&self) -> &str {
        &self.name
    }

    /// 它的 cgroup 目录。按名字推出来的（六个系统实测都在这个位置）；`systemd-run` 起来之前还不在。
    pub(super) fn directory(&self) -> &Path {
        &self.directory
    }

    /// 收掉：里面还有进程的话一起结束。目录本来就不在（`systemd-run` 没起来）算收掉了，不起进程。
    /// 没成时返回要记进日志的码；调用方只记日志，不改这次调用的结果。
    pub(super) async fn release(&self) -> Result<(), &'static str> {
        if !self.directory.exists() {
            return Ok(());
        }
        let mut command = crate::process::no_window::tokio_command(&self.systemctl);
        command
            .args(STOP_ARGS)
            .arg(&self.name)
            .current_dir(LAUNCHER_CWD)
            .env_clear()
            .env(ENV_RUNTIME_DIR, &self.runtime_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            // 等的那一方中途不等了（超时、任务被取消）就结束它，不留进程。
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| RELEASE_FAILED)?;
        match tokio::time::timeout(RELEASE_TIMEOUT, child.wait()).await {
            Ok(Ok(status)) if status.success() && !self.directory.exists() => Ok(()),
            Ok(_) => Err(RELEASE_FAILED),
            Err(_) => Err(RELEASE_TIMED_OUT),
        }
    }

    /// 收掉；没成记一行日志。返回收掉了没有。
    pub(super) async fn release_logged(&self) -> bool {
        match self.release().await {
            Ok(()) => true,
            Err(code) => {
                tracing::warn!(
                    code,
                    slice = %self.name,
                    "整组上限用的 slice 没收掉，留给下次启动清；这次调用的结果不受影响"
                );
                false
            }
        }
    }

    /// 没收掉的时候用：等到里面一个进程都没有（目录没了也算），最多等 [`EMPTY_TIMEOUT`]。
    pub(super) async fn emptied(&self) -> bool {
        let started = Instant::now();
        loop {
            if processes_in(&self.directory) == 0 {
                return true;
            }
            if started.elapsed() >= EMPTY_TIMEOUT {
                return false;
            }
            tokio::time::sleep(EMPTY_POLL).await;
        }
    }
}

/// 这个 cgroup 和它下面各层里的进程数。目录或文件不在算 0 个；在但读不了算有（确认不了就不能说没有）。
fn processes_in(directory: &Path) -> usize {
    let here = match std::fs::read_to_string(directory.join(PROCS_FILE)) {
        Ok(text) => text.lines().count(),
        Err(error) if error.kind() == ErrorKind::NotFound => 0,
        Err(_) => 1,
    };
    let below: usize = std::fs::read_dir(directory)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| processes_in(&entry.path()))
        .sum();
    here + below
}

#[cfg(test)]
#[path = "linux_cgroup_slice_tests.rs"]
mod tests;
