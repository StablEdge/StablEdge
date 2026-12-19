//! 更新安装包的后台下载与落盘（应用内更新第一档，`docs/安装器与更新方案.md` §5.5）。
//!
//! 界面发现新版本后调 [`UpdateStaging::stage`]：宿主向更新服务器再确认一次版本，下载并验签，
//! 把安装包写进应用缓存目录，记下版本号和 SHA-256。之后有两条路把它装上：
//!
//! - 用户点「重启并更新」：[`UpdateStaging::install_staged`]（在 `install.rs`）启动安装包，然后应用退出；
//! - 用户正常退出应用：退出时静默安装（第二档，[`crate::update_exit_install`]）去装。
//!   这里登记、作废安装包时同步告诉它的闸门；「重启并更新」启动安装包前先在闸门上占住「已启动」，
//!   同一个包两条路只会启动一次。
//!
//! 记录只在内存里。进程重启后磁盘上剩下的安装包不再使用，启动时清掉：
//! 重新确认它验过签名要用到更新插件没有公开的函数，而磁盘上的任何记录都可能被改，不能当依据。
//!
//! 强制更新和更新窗口里的「下载并安装」不经过这里，仍然走更新插件自己的下载安装。
//!
//! Linux（deb、rpm）另走一条：检查、下载、安装全在宿主，安装交给更新安装小程序（pkexec 提权），
//! 强制更新和「下载并安装」也走这一条，退出时静默安装不做。入口在 [`host`]，实现在 `*_linux.rs`。

mod cache;
#[cfg(target_os = "linux")]
mod cache_linux;
#[cfg(test)]
mod cache_tests;
#[cfg(target_os = "linux")]
mod check_linux;
pub mod codes;
mod constants;
mod error;
mod fetch;
#[cfg(test)]
mod gate_tests;
#[cfg(any(target_os = "linux", test))]
mod helper_outcome;
pub(crate) mod host;
mod install;
#[cfg(target_os = "linux")]
mod install_linux;
// 「重启并更新」启动 NSIS 安装包的参数；Linux 由安装小程序装，不编。
#[cfg(not(target_os = "linux"))]
mod launch;
#[cfg(any(target_os = "linux", test))]
mod linux_constants;
#[cfg(any(target_os = "linux", test))]
mod linux_package;
#[cfg(target_os = "linux")]
mod stage_linux;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::AppHandle;

use crate::update_exit_install::{ExitInstallGate, StagedInstaller, GATE};

use constants::LOG_TARGET;
#[cfg(feature = "gui")]
use constants::SWEEP_THREAD_NAME;
pub(crate) use error::StagingError;

/// 进程内唯一的一份，接着进程内唯一的退出安装闸门。
pub(crate) static STAGING: UpdateStaging = UpdateStaging::new(&GATE);

/// 已经落盘并验过签名的安装包。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StagedPackage {
    pub(crate) version: String,
    /// 绝对路径。
    pub(crate) path: PathBuf,
    /// 落盘时算的 SHA-256（小写十六进制）；启动安装包之前拿它再核对一次文件。
    pub(crate) sha256: String,
    pub(crate) size_bytes: u64,
    /// Linux：清单里的签名字符串原文，安装时交给小程序再验一次。
    #[cfg(target_os = "linux")]
    pub(crate) signature: Option<String>,
    /// Linux：清单里的修订号；清单没带时为 `None`。
    #[cfg(target_os = "linux")]
    pub(crate) revision: Option<u32>,
}

/// 给界面看的那部分：路径和哈希不出宿主。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StagedUpdate {
    pub version: String,
    pub size_bytes: u64,
}

impl From<StagedPackage> for StagedUpdate {
    fn from(package: StagedPackage) -> Self {
        Self {
            version: package.version,
            size_bytes: package.size_bytes,
        }
    }
}

/// 交给退出安装闸门的那部分：退出时只需要版本、路径和哈希。
impl From<&StagedPackage> for StagedInstaller {
    fn from(package: &StagedPackage) -> Self {
        Self {
            version: package.version.clone(),
            path: package.path.clone(),
            sha256: package.sha256.clone(),
        }
    }
}

pub(crate) struct UpdateStaging {
    /// 同一时刻只跑一次查询加下载。
    downloading: AtomicBool,
    staged: Mutex<Option<StagedPackage>>,
    /// 安装包已经交给安装器、应用正在退出。
    launched: AtomicBool,
    /// 退出时静默安装的闸门：登记和作废跟着告诉它，启动安装包前先在它那里占住「已启动」。
    exit_gate: &'static ExitInstallGate,
}

impl UpdateStaging {
    pub(crate) const fn new(exit_gate: &'static ExitInstallGate) -> Self {
        Self {
            downloading: AtomicBool::new(false),
            staged: Mutex::new(None),
            launched: AtomicBool::new(false),
            exit_gate,
        }
    }

    /// 当前已就绪的安装包。
    pub(crate) fn staged(&self) -> Option<StagedPackage> {
        lock(&self.staged).clone()
    }

    /// **第二档落点 ①**：安装包验签并落盘完成，从这里起可以拿去安装。
    /// 登记的唯一入口；退出安装闸门在这里接过 `package`，用户退出时装的就是这一份。
    fn record_staged(&self, package: StagedPackage) {
        tracing::info!(
            target: LOG_TARGET,
            version = %package.version,
            size_bytes = package.size_bytes,
            "update package staged"
        );
        self.exit_gate
            .set_staged(Some(StagedInstaller::from(&package)));
        *lock(&self.staged) = Some(package);
    }

    /// **第二档落点 ②**：已登记的安装包作废（要换新版本、文件对不上哈希或读不出来）。
    /// 作废的唯一入口；没有登记时调用也无妨。退出安装闸门那一份跟着作废。
    fn clear_staged(&self) {
        *lock(&self.staged) = None;
        self.exit_gate.set_staged(None);
    }

    /// 后台下载 `expected_version` 的安装包并落盘。这个版本已经就绪且文件没变时直接返回。
    /// `target` 是界面传来的更新通道，原样交给更新插件替换清单地址里的 `{{target}}`。
    /// Linux 走 `stage_linux`（[`host::stage_on_host`] 分派），不编这一份。
    #[cfg(all(feature = "gui", not(target_os = "linux")))]
    pub(crate) async fn stage(
        &self,
        app: &AppHandle,
        expected_version: &str,
        target: &str,
    ) -> Result<StagedPackage, StagingError> {
        if !cfg!(target_os = "windows") {
            return Err(StagingError::UnsupportedPackage);
        }
        // 不是安装包装的（npm、纯终端 zip）：不下载安装包。这时更新插件也没注册，
        // 必须在下面取插件构造器之前挡掉。
        if !crate::install_source::allows_in_app_update() {
            return Err(StagingError::NotConfigured);
        }
        if !fetch::updater_configured(app) {
            return Err(StagingError::NotConfigured);
        }
        if self.launched.load(Ordering::SeqCst) {
            return Err(StagingError::InProgress);
        }
        let file_name =
            cache::installer_file_name(expected_version).ok_or(StagingError::NoUpdate)?;
        if let Some(package) = self.intact_staged(expected_version).await {
            return Ok(package);
        }
        let _flight = Flight::begin(&self.downloading).ok_or(StagingError::InProgress)?;

        let bytes = fetch::download_verified(app, expected_version, target).await?;
        if !cache::is_installer(&bytes) {
            return Err(StagingError::UnsupportedPackage);
        }
        let dir = cache::staging_dir().map_err(StagingError::Write)?;
        // 下载期间用户可能已经点了「重启并更新」：那个安装包正在运行，不能再动目录。
        if self.launched.load(Ordering::SeqCst) {
            return Err(StagingError::InProgress);
        }
        // 落盘会清掉目录里的旧安装包，所以先让旧登记作废。
        self.clear_staged();
        let version = expected_version.to_owned();
        let package = run_blocking(move || {
            cache::store(&dir, &file_name, version, &bytes)
                .map_err(|error| StagingError::Write(error.to_string()))
        })
        .await?;
        self.record_staged(package.clone());
        Ok(package)
    }

    /// 已登记的 `version` 安装包，且磁盘上的文件还是落盘时那一份。
    /// 版本对得上但文件变了或读不出来时，登记作废并返回 `None`。
    async fn intact_staged(&self, version: &str) -> Option<StagedPackage> {
        let package = self.staged().filter(|package| package.version == version)?;
        let probe = package.clone();
        let intact = run_blocking(move || Ok(cache::file_matches(&probe.path, &probe.sha256)))
            .await
            .unwrap_or(false);
        if intact {
            return Some(package);
        }
        tracing::warn!(
            target: LOG_TARGET,
            version = %package.version,
            "staged update package no longer matches its recorded hash; discarded"
        );
        self.clear_staged();
        None
    }
}

/// 启动时清掉上个进程留下的安装包：记录只在内存里，磁盘上剩的已经用不上了。
#[cfg(feature = "gui")]
pub(crate) fn sweep_on_startup(app: &AppHandle) {
    if !fetch::updater_configured(app) {
        return;
    }
    let Ok(dir) = cache::staging_dir() else {
        return;
    };
    let spawned = std::thread::Builder::new()
        .name(SWEEP_THREAD_NAME.into())
        .spawn(move || cache::sweep_leftovers(&dir));
    if let Err(error) = spawned {
        tracing::debug!(target: LOG_TARGET, %error, "stale update package sweep not started");
    }
}

/// 「下载中」标记；离开作用域（成功、失败、被取消）时复位。
struct Flight<'a>(&'a AtomicBool);

impl<'a> Flight<'a> {
    /// 已经有一次下载在进行时返回 `None`。
    fn begin(flag: &'a AtomicBool) -> Option<Self> {
        if flag.swap(true, Ordering::SeqCst) {
            return None;
        }
        Some(Self(flag))
    }
}

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 读盘、写盘、算哈希都放到阻塞线程池，不占异步运行时的工作线程。
async fn run_blocking<T, F>(task: F) -> Result<T, StagingError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StagingError> + Send + 'static,
{
    crate::runtime::spawn_blocking(task)
        .await
        .map_err(|error| StagingError::Write(error.to_string()))?
}

/// 持锁的地方都只是整体赋值或克隆，锁中毒时里面的值仍然完整，直接取用。
fn lock<T>(slot: &Mutex<T>) -> MutexGuard<'_, T> {
    slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
