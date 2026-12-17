//! 退出时静默安装（应用内更新第二档）。
//!
//! 新版本的安装包已经下载好并验过签名时，用户正常退出应用，宿主在退出清理做完之后
//! 调起安装包静默安装，下次打开就是新版本。
//!
//! 不走 updater 插件的 `install()`：它的 quiet 模式写死带 `/R`，装完会把应用重新拉起来；
//! 安装模式又是全局配置，没法只在这一条路径上改。所以这里自己调内核，参数见
//! [`constants::INSTALLER_ARGS`]。
//!
//! 分工：下载、验签、落盘归 [`crate::update_staging`]，它登记或作废安装包时调
//! [`ExitInstallGate::set_staged`]，「重启并更新」自己启动安装包前调
//! [`ExitInstallGate::mark_launched`]；更新策略允不允许静默安装由界面判断，
//! 经 [`ExitInstallGate::set_armed`] 告诉宿主（命令入口在 `commands::update_exit_install`）。
//! 两边都只存在内存里：进程重启后要等它们各自再登记一次。
//!
//! 核对文件哈希（[`verify`]）和分离启动安装包（[`launch`]）只有这里一份，
//! 「重启并更新」那条路径也用它们，只是传的参数不同。

mod constants;
pub(crate) mod launch;
#[cfg(test)]
mod tests;
pub(crate) mod verify;

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

use crate::crash::ExitReason;

use constants::{INSTALLER_ARGS, LOG_TARGET};

/// 进程内唯一的一份；界面登记、退出事件消费。
pub(crate) static GATE: ExitInstallGate = ExitInstallGate::new();

/// 已经落盘并验过签名的安装包。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StagedInstaller {
    pub(crate) version: String,
    pub(crate) path: PathBuf,
    /// 落盘时算的 SHA-256（十六进制）；启动前拿它再核对一次文件。
    pub(crate) sha256: String,
}

/// 这次退出不安装的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Skip {
    /// 界面没有登记：策略不允许、没轮到放量、用户关了自动更新，或者根本没有新版本。
    NotArmed,
    /// 不是用户主动退出：关机、重启应用、更新后重启、异常结束都不装。
    NotUserExit,
    NothingStaged,
    /// 登记的版本和磁盘上的安装包不是同一版。
    VersionMismatch,
    /// 本进程已经把安装包交给过内核，同一个包只启动一次。
    AlreadyLaunched,
    FileUnreadable,
    HashMismatch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    Launched { pid: u32 },
    Skipped(Skip),
    LaunchFailed,
}

pub(crate) struct ExitInstallGate {
    armed_version: Mutex<Option<String>>,
    staged: Mutex<Option<StagedInstaller>>,
    launched: AtomicBool,
}

impl ExitInstallGate {
    pub(crate) const fn new() -> Self {
        Self {
            armed_version: Mutex::new(None),
            staged: Mutex::new(None),
            launched: AtomicBool::new(false),
        }
    }

    /// 界面登记的入口：带版本号表示这一版允许退出时静默安装，不带或只有空白表示解除。
    pub(crate) fn set_armed(&self, version: Option<&str>) {
        match version.filter(|version| !version.trim().is_empty()) {
            Some(version) => self.arm(version),
            None => self.disarm(),
        }
    }

    /// 登记「这一版允许退出时静默安装」。
    pub(crate) fn arm(&self, version: &str) {
        let previous = lock(&self.armed_version).replace(version.to_owned());
        if previous.as_deref() != Some(version) {
            tracing::info!(target: LOG_TARGET, version, "exit install armed");
        }
    }

    pub(crate) fn disarm(&self) {
        if lock(&self.armed_version).take().is_some() {
            tracing::info!(target: LOG_TARGET, "exit install disarmed");
        }
    }

    /// 交出已落盘并验过签名的安装包；传 `None` 表示那份安装包作废了。
    pub(crate) fn set_staged(&self, staged: Option<StagedInstaller>) {
        *lock(&self.staged) = staged;
    }

    /// 当前交过来的安装包。
    pub(crate) fn staged(&self) -> Option<StagedInstaller> {
        lock(&self.staged).clone()
    }

    /// 别的路径（「重启并更新」）要自己启动安装包之前调用：占住「已启动」，退出时不再启动第二次。
    /// 返回 `false` 表示已经被占了（安装包已经交给过内核），调用方不要再启动。
    /// 占住之后没启动成，用 [`Self::unmark_launched`] 放开。
    pub(crate) fn mark_launched(&self) -> bool {
        !self.launched.swap(true, Ordering::SeqCst)
    }

    /// [`Self::mark_launched`] 占住之后内核没启动成：放开，之后的重试和退出时静默安装照常。
    pub(crate) fn unmark_launched(&self) {
        self.launched.store(false, Ordering::SeqCst);
    }

    /// 在退出清理全部做完之后调用。任何一步不满足都只记日志，不阻塞退出。
    pub(crate) fn run_on_exit(&self, reason: Option<ExitReason>) {
        let spawn = |installer: &Path| launch::spawn_detached(installer, &INSTALLER_ARGS);
        match self.run_staged_with(reason, spawn) {
            Outcome::Launched { pid } => {
                tracing::info!(target: LOG_TARGET, pid, "exit install launched");
            }
            Outcome::Skipped(skip) => {
                tracing::debug!(target: LOG_TARGET, ?skip, "exit install skipped");
            }
            // 失败原因已经在启动处记过。
            Outcome::LaunchFailed => {}
        }
    }

    /// [`Self::run_on_exit`] 的本体：拿当前交过来的安装包走一遍判断；`spawn` 是实际创建进程的函数。
    pub(crate) fn run_staged_with(
        &self,
        reason: Option<ExitReason>,
        spawn: impl FnOnce(&Path) -> io::Result<u32>,
    ) -> Outcome {
        let staged = self.staged();
        self.run_with(reason, staged.as_ref(), spawn)
    }

    fn run_with(
        &self,
        reason: Option<ExitReason>,
        staged: Option<&StagedInstaller>,
        spawn: impl FnOnce(&Path) -> io::Result<u32>,
    ) -> Outcome {
        let staged = match self.check(reason, staged) {
            Ok(staged) => staged,
            Err(skip) => return Outcome::Skipped(skip),
        };
        match verify::file_matches(&staged.path, &staged.sha256) {
            Ok(true) => {}
            Ok(false) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    version = %staged.version,
                    "staged installer no longer matches its recorded hash; not installing"
                );
                return Outcome::Skipped(Skip::HashMismatch);
            }
            Err(error) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    version = %staged.version,
                    %error,
                    "staged installer cannot be read; not installing"
                );
                return Outcome::Skipped(Skip::FileUnreadable);
            }
        }
        // 核对文件要读盘，期间别的路径可能已经启动了内核；以这里的原子交换为准。
        if self.launched.swap(true, Ordering::SeqCst) {
            return Outcome::Skipped(Skip::AlreadyLaunched);
        }
        match spawn(&staged.path) {
            Ok(pid) => Outcome::Launched { pid },
            Err(error) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    version = %staged.version,
                    %error,
                    "failed to launch installer on exit"
                );
                Outcome::LaunchFailed
            }
        }
    }

    /// 不读盘的前置判断。
    fn check<'a>(
        &self,
        reason: Option<ExitReason>,
        staged: Option<&'a StagedInstaller>,
    ) -> Result<&'a StagedInstaller, Skip> {
        let armed = lock(&self.armed_version).clone().ok_or(Skip::NotArmed)?;
        if !is_user_exit(reason) {
            return Err(Skip::NotUserExit);
        }
        let staged = staged.ok_or(Skip::NothingStaged)?;
        if staged.version != armed {
            return Err(Skip::VersionMismatch);
        }
        if self.launched.load(Ordering::SeqCst) {
            return Err(Skip::AlreadyLaunched);
        }
        Ok(staged)
    }
}

/// 持锁的地方都只是整体赋值或克隆，锁中毒时里面的值仍然完整，直接取用。
fn lock<T>(slot: &Mutex<T>) -> MutexGuard<'_, T> {
    slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 只有用户自己点了退出才装：关闭按钮 / 关闭行为选择退出，或托盘菜单「退出」。
/// 没登记意图的退出（比如关机前窗口全关）不算。
fn is_user_exit(reason: Option<ExitReason>) -> bool {
    matches!(reason, Some(ExitReason::UserExit | ExitReason::TrayExit))
}
