//! Linux：「重启并更新」——经 pkexec 让更新安装小程序装上已下载的包，装好后重启应用。
//!
//! 小程序自己验签、核对包、比版本、调 apt / dnf，宿主只负责把文件和签名交给它，读回结果：
//!
//! - 装好了：登记退出原因，重启（`AppHandle::restart` 用启动时的程序路径，包已经把它换成新版）；
//! - 没装上：放开「已启动」，应用照常运行，界面按错误码提示；包本身不能用时丢掉登记，下次重下。
//!
//! 等小程序的时候不设时限、不杀进程：用户可能正对着授权框，包管理器装到一半被杀比等着更糟。

use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::sync::atomic::Ordering;

use tauri::AppHandle;

use crate::cli::install::system_pkg::{
    ELEVATOR_PROGRAM, SYSTEM_INSTALL_WORKDIR, SYSTEM_PROGRAM_DIRS,
};
use crate::crash::ExitReason;

use super::constants::LOG_TARGET;
use super::helper_outcome::{log_excerpt, parse_outcome, HelperOutcome};
use super::linux_constants::{
    HELPER_OPT_PACKAGE, HELPER_OPT_SIGNATURE, HELPER_PATH, HELPER_SUBCOMMAND,
};
use super::stage_linux::helper_present;
use super::{StagedPackage, StagingError, UpdateStaging};

/// 只在系统目录里找 pkexec，不看 `PATH`（和命令行工具安装那条线同一个规矩）。
fn find_elevator() -> Option<PathBuf> {
    SYSTEM_PROGRAM_DIRS
        .iter()
        .map(|dir| Path::new(dir).join(ELEVATOR_PROGRAM))
        .find(|path| path.is_file())
}

impl UpdateStaging {
    /// 「重启并更新」：交给小程序安装 `version`（修订号 `revision`，不传表示不核对），装好就重启。
    pub(crate) async fn install_linux(
        &self,
        app: &AppHandle,
        version: &str,
        revision: Option<u32>,
    ) -> Result<(), StagingError> {
        if !helper_present() {
            return Err(StagingError::HelperMissing);
        }
        let elevator = find_elevator().ok_or(StagingError::ElevatorMissing)?;
        let Some(package) = self.claim_for_install(version).await? else {
            return Ok(());
        };
        let signature = package
            .signature
            .clone()
            .filter(|_| revision.is_none() || package.revision == revision);
        let Some(signature) = signature else {
            // 登记的不是界面要的那一份（同一版本重新出过包）：放开，让界面重新下载。
            self.launched.store(false, Ordering::SeqCst);
            return Err(StagingError::NotStaged);
        };
        if !self.exit_gate.mark_launched() {
            return Ok(());
        }
        tracing::info!(
            target: LOG_TARGET,
            version = %package.version,
            revision = ?package.revision,
            "handing update package to the install helper"
        );
        let output = match run_helper(&elevator, &package.path, &signature).await {
            Ok(output) => output,
            Err(error) => {
                self.release_install_claim();
                tracing::warn!(target: LOG_TARGET, %error, "failed to start the install helper");
                return Err(StagingError::Launch(error.to_string()));
            }
        };
        if !output.stderr.is_empty() {
            tracing::info!(
                target: LOG_TARGET,
                stderr = %log_excerpt(&output.stderr),
                "install helper said"
            );
        }
        match parse_outcome(output.status.code(), &output.stdout) {
            HelperOutcome::Installed { detail } => {
                tracing::info!(target: LOG_TARGET, version = %package.version, %detail, "update installed; restarting");
                crate::crash::end_session(ExitReason::UpdateRestart);
                app.restart()
            }
            HelperOutcome::Failed { failure, detail } => {
                self.release_install_claim();
                self.after_failed_install(&package, failure.discards_package());
                tracing::warn!(
                    target: LOG_TARGET,
                    version = %package.version,
                    code = failure.code(),
                    exit = ?output.status.code(),
                    %detail,
                    "update install failed; app keeps running"
                );
                Err(StagingError::Install { failure, detail })
            }
        }
    }

    /// 没装上：两边的「已启动」都放开，用户可以重试。
    fn release_install_claim(&self) {
        self.exit_gate.unmark_launched();
        self.launched.store(false, Ordering::SeqCst);
    }

    /// 包本身不能用（签名、包、版本不对）：丢掉登记，下次检查时重新下载。
    fn after_failed_install(&self, package: &StagedPackage, discard: bool) {
        if !discard {
            return;
        }
        tracing::info!(target: LOG_TARGET, version = %package.version, "staged update package discarded");
        self.clear_staged();
    }
}

/// `pkexec <小程序> install --package <路径> --signature <签名>`，等它退出。
/// 标准输入接空，标准输出、标准错误收回来；工作目录在 `/`。
async fn run_helper(elevator: &Path, package: &Path, signature: &str) -> std::io::Result<Output> {
    crate::process::no_window::tokio_command(elevator)
        .arg(HELPER_PATH)
        .arg(HELPER_SUBCOMMAND)
        .arg(HELPER_OPT_PACKAGE)
        .arg(package)
        .arg(HELPER_OPT_SIGNATURE)
        .arg(signature)
        .current_dir(SYSTEM_INSTALL_WORKDIR)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
}
