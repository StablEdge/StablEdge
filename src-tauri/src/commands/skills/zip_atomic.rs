//! Skill 包"原子替换"语义的解压实现。
//!
//! 提供给 [`super::sync::skill_sync_now`] 增量更新与
//! [`super::marketplace::skill_marketplace_install`] 首次安装两条链路统一调用，
//! 把 zip 解压到 `dest` 同级 staging，再用两步 `rename` 把新版本切换到 `dest`，
//! 失败一律回滚 backup → dest，**保证 `dest` 不会被破坏到中间态**。
//!
//! 引入动机（评审 Round 1）：原先两处下载路径都是"先 `remove_dir_all(&dest)`
//! 再 `extract_zip(&dest)`"的顺序；一旦解压失败 `continue` / `return Err`，
//! 旧目录已经被清空，于是"同步失败 / 安装失败"直接升级为"破坏已有本地副本"。
//! 本模块抽出 [`extract_zip_file_atomic_with_limits`] 让两条链路共用一份不破坏副本的实现。
//! Q-81 起入参是下载到磁盘的临时归档（不再是整包内存字节），由调用方在 `spawn_blocking` 里调用。
//!
//! 设计要点：
//! - **解压失败**：staging 被清理，`dest` 不被触碰，调用方拿到 `Err` 但本地
//!   旧版本仍可用。
//! - **两步 rename**：`rename(dest → backup)` 成功后，若 `rename(staging
//!   → dest)` 失败，会把 `backup` rename 回 `dest`——尽最大努力让 `dest`
//!   回到调用前状态。
//! - **backup / staging 清理**：不作为命令返回错误路径（`let _ =`），残留
//!   目录由后续独立 GC 切片扫（与 skills 域 "clean-up 纪律"一致）。
//! - **文件名安全**：`dest` 的 `file_name` 仅用于合成 `.<name>.staging`
//!   / `.<name>.backup` 两个姊妹路径，不能含 path separator；此处做
//!   `validate_file_name` 快速校验，防御性地拒掉异常 slug。
//! - **解包上限**（Q136-A7）：经共享核心 `security::archive_extract`，按
//!   `StagingLimits::LOCAL_INSTALL` 限制条目数、单文件、总量与压缩比，字节按实际写出计；
//!   超限以及 `..` / 绝对路径 / 符号链接条目一律整包拒绝（原先静默跳过不安全条目），
//!   错误以 `SKILL_INSTALL_*` 码返回，见 [`ZipInstallError`]。

use crate::commands::error::SerializableError;
use crate::commands::skills::install::map_install_error;
use crate::security::archive_extract;
use crate::security::skill_install::{SkillInstallError, StagingLimits};
use std::path::Path;

/// 市场 / 第三方 Skill 解包链路的错误：包本身不合规（超限、不安全路径等）时带
/// `SKILL_INSTALL_*` 码；其余落盘步骤沿用调用方各自的 `*_OP_FAILED` 码。
#[derive(Debug)]
pub(super) enum ZipInstallError {
    Package(SkillInstallError),
    Operation(String),
}

impl ZipInstallError {
    /// `operation` 把落盘类失败包成调用方的域错误；包不合规时直接给 `SKILL_INSTALL_*` 码。
    pub(super) fn into_command_error(
        self,
        operation: impl FnOnce(String) -> SerializableError,
    ) -> SerializableError {
        match self {
            Self::Package(error) => map_install_error(error),
            Self::Operation(message) => operation(message),
        }
    }
}

impl From<archive_extract::ArchiveExtractError> for ZipInstallError {
    fn from(error: archive_extract::ArchiveExtractError) -> Self {
        Self::Package(error.into())
    }
}

impl From<String> for ZipInstallError {
    fn from(message: String) -> Self {
        Self::Operation(message)
    }
}

/// 从磁盘上的归档解到专用暂存目录 `dest`（Q-81：不再把整包读进内存，经 `BufReader`
/// 流式读文件，大小以打开后的句柄为准）；失败时 `dest` 被整个删除。
pub(super) fn extract_zip_file(
    archive: &Path,
    dest: &Path,
    limits: StagingLimits,
) -> Result<(), ZipInstallError> {
    let file = std::fs::File::open(archive).map_err(|e| format!("打开下载临时文件失败: {e}"))?;
    let archive_len = file
        .metadata()
        .map_err(|e| format!("读取下载临时文件大小失败: {e}"))?
        .len();
    archive_extract::extract_all(
        std::io::BufReader::new(file),
        archive_len,
        dest,
        &limits.extract_limits(),
    )?;
    Ok(())
}

/// **原子替换**语义的解压：从磁盘归档 `archive` 解到 `dest` 同级的 `.<name>.staging/`
/// 暂存目录，成功后用 `rename(dest → .<name>.backup)` + `rename(staging → dest)` 的
/// 两步 rename 把新版本切换到目标位置；任何一步失败都会尽力回滚，并保证
/// **旧 `dest` 内容不会被破坏**。上限可注入：生产只用 `LOCAL_INSTALL`，单测注入小上限。
///
/// 详见模块顶部说明。阻塞 IO，调用方须放在 `spawn_blocking` 里（Q-81）。
pub(super) fn extract_zip_file_atomic_with_limits(
    archive: &Path,
    dest: &Path,
    limits: StagingLimits,
) -> Result<(), ZipInstallError> {
    let parent = dest
        .parent()
        .ok_or_else(|| format!("dest 无父目录: {:?}", dest))?;
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("dest 文件名非法: {:?}", dest))?;
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.contains('/')
        || file_name.contains('\\')
    {
        return Err(format!("dest 文件名含非法字符: {}", file_name).into());
    }

    let staging = parent.join(format!(".{}.staging", file_name));
    let backup = parent.join(format!(".{}.backup", file_name));

    if staging.exists() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }

    std::fs::create_dir_all(&staging).map_err(|e| format!("创建 staging 目录失败: {}", e))?;

    // 解包失败时共享核心已删掉 staging；打开归档就失败时它还没接手，这里补删。`dest` 未被触碰。
    if let Err(error) = extract_zip_file(archive, &staging, limits) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }

    let dest_existed = dest.exists();
    if dest_existed {
        if let Err(e) = std::fs::rename(dest, &backup) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("备份旧目录失败: {}", e).into());
        }
    }

    if let Err(e) = std::fs::rename(&staging, dest) {
        if dest_existed && backup.exists() {
            if let Err(e2) = std::fs::rename(&backup, dest) {
                tracing::warn!(
                    "extract_zip_atomic: 替换失败后回滚 backup → dest 也失败（残留需 GC）: dest={:?} err={} rollback_err={}",
                    dest,
                    e,
                    e2
                );
            }
        }
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!("切换新目录失败: {}", e).into());
    }

    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// 命令入口用的原子解包（`LOCAL_INSTALL` 上限）：包本身不合规（解包超限、不安全路径、
/// 符号链接、无法解析）返回对应的 `SKILL_INSTALL_*` 码（Q136-A7），其余落盘失败经
/// `op_err(op_step, ..)` 包成调用方的域错误；两种情况旧本地副本都保持不动。
pub(super) fn extract_zip_file_atomic_or(
    archive: &Path,
    dest: &Path,
    op_step: &str,
    op_err: fn(&str, String) -> SerializableError,
) -> Result<(), SerializableError> {
    extract_zip_file_atomic_with_limits(archive, dest, StagingLimits::LOCAL_INSTALL)
        .map_err(|e| e.into_command_error(|m| op_err(op_step, m)))
}

#[cfg(test)]
#[path = "zip_atomic_tests.rs"]
pub(super) mod tests;
