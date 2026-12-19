//! 「重启并更新」：把已登记的安装包交给安装器，然后让应用正常退出。
//!
//! 下载、落盘和登记在 `mod.rs`；这里只管交出和启动。同一个安装包只交出一次、
//! 只启动一次，和退出时静默安装（[`crate::update_exit_install`]）之间靠闸门上的「已启动」互斥。

//! Linux 的「重启并更新」在 `install_linux.rs`，只共用这里的 [`UpdateStaging::claim_for_install`]；
//! 启动安装包那两步在 Linux 上不编（`launch_claimed` 仍留给各平台共用的闸门测试）。

#[cfg(any(not(target_os = "linux"), test))]
use std::io;
#[cfg(any(not(target_os = "linux"), test))]
use std::path::Path;
use std::sync::atomic::Ordering;

#[cfg(all(feature = "gui", not(target_os = "linux")))]
use tauri::AppHandle;

#[cfg(all(feature = "gui", not(target_os = "linux")))]
use crate::commands::window_close_policy::exit_with;
#[cfg(all(feature = "gui", not(target_os = "linux")))]
use crate::crash::ExitReason;

#[cfg(any(not(target_os = "linux"), test))]
use super::constants::LOG_TARGET;
#[cfg(all(feature = "gui", not(target_os = "linux")))]
use super::launch;
use super::{StagedPackage, StagingError, UpdateStaging};

impl UpdateStaging {
    /// 「重启并更新」：核对文件，启动安装包，然后让应用正常退出。
    #[cfg(all(feature = "gui", not(target_os = "linux")))]
    pub(crate) async fn install_staged(
        &self,
        app: &AppHandle,
        version: &str,
    ) -> Result<(), StagingError> {
        let Some(package) = self.claim_for_install(version).await? else {
            return Ok(());
        };
        let Some(pid) = self.launch_claimed(&package, launch::spawn_restart_install)? else {
            // 退出时静默安装已经把它交给安装器了：应用正在退出，不启动第二次。
            return Ok(());
        };
        tracing::info!(
            target: LOG_TARGET,
            version = %package.version,
            pid,
            "update installer launched; exiting"
        );
        // 走应用统一的退出入口（登记退出原因后正常退出），子进程和托盘照常收尾。
        // 退出原因不是用户退出，闸门上「已启动」也占着，退出时静默安装不会再装一次。
        exit_with(app, ExitReason::UpdateRestart);
        Ok(())
    }

    /// 把已经交出的安装包启动起来，成功返回安装器的进程号；`spawn` 是实际创建进程的函数。
    ///
    /// **第二档落点 ③**：启动前先在退出安装闸门上占住「已启动」。已经被占了（退出时静默安装
    /// 先启动了它）返回 `Ok(None)`，不启动。启动失败时两边的「已启动」都放开：应用不退出，
    /// 用户可以重试，之后正常退出时的静默安装也照常。
    #[cfg(any(not(target_os = "linux"), test))]
    pub(super) fn launch_claimed(
        &self,
        package: &StagedPackage,
        spawn: impl FnOnce(&Path) -> io::Result<u32>,
    ) -> Result<Option<u32>, StagingError> {
        if !self.exit_gate.mark_launched() {
            return Ok(None);
        }
        match spawn(&package.path) {
            Ok(pid) => Ok(Some(pid)),
            Err(error) => {
                self.exit_gate.unmark_launched();
                self.launched.store(false, Ordering::SeqCst);
                tracing::warn!(
                    target: LOG_TARGET,
                    version = %package.version,
                    %error,
                    "failed to launch update installer"
                );
                Err(StagingError::Launch(error.to_string()))
            }
        }
    }

    /// 取出要交给安装器的安装包。版本和登记的不一致、文件不在或对不上哈希时拒绝；
    /// 已经交出去过（应用正在退出）返回 `Ok(None)`，调用方不再启动第二次。
    pub(super) async fn claim_for_install(
        &self,
        version: &str,
    ) -> Result<Option<StagedPackage>, StagingError> {
        let package = self
            .intact_staged(version)
            .await
            .ok_or(StagingError::NotStaged)?;
        // 核对文件要读盘，期间可能有第二次点击进来；以这里的原子交换为准，同一个包只交出一次。
        if self.launched.swap(true, Ordering::SeqCst) {
            return Ok(None);
        }
        Ok(Some(package))
    }
}
