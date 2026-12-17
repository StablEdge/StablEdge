//! 市场 / 第三方 Skill 安装的下载临时归档与阻塞解包（Q-81）。
//!
//! - **下载**：响应体经共享的 [`response_to_file`] 流式写到
//!   `{user_root}/cache/skill_install/dl-*/archive.zip`，内存只持有当前一个网络分块；
//!   压缩包上限按调用方预设（`LOCAL_INSTALL` / `THIRDPARTY_REPO`）在流式过程中强制，
//!   超限立即中止并删掉半截文件。
//! - **解包**：[`run_blocking`] 把临时归档守卫移进 `spawn_blocking`，解包从文件读；
//!   成功、失败或任务 panic 都在阻塞线程上删除临时目录，不占 tokio 工作线程。
//! - **残留**：临时目录是 `SkillInstallService` staging 根（`cache/skill_install/`）的直接
//!   子目录 `dl-*`。进程崩溃留下的残留由 `skill_install::helpers::cleanup_stale_preview_dirs`
//!   在宿主启动 / 换绑账号时按 `PREVIEW_TTL` 回收；登记见 docs/data-lifecycle.md。

use crate::commands::error::SerializableError;
use crate::commands::skills::types::marketplace_err;
use crate::commands::skills::zip_atomic::{extract_zip_file_atomic_or, ZipInstallError};
use crate::security::skill_install::{response_to_file, SkillInstallError, StagingLimits};
use crate::state::paths;
use std::path::{Path, PathBuf};

/// 与 `SkillInstallService` 的 staging 根同名（`cache_dir.join("skill_install")`）。
const STAGING_DIR: &str = "skill_install";
const TEMP_DIR_PREFIX: &str = "dl-";
const ARCHIVE_FILE: &str = "archive.zip";

/// 一个下载临时归档：守卫释放时连同专用临时目录一起删除。
pub(super) struct TempArchive {
    _dir: tempfile::TempDir,
    path: PathBuf,
}

impl TempArchive {
    /// 在 `{user_root}/cache/skill_install/` 下建专用临时目录；归档文件由下载创建。
    pub(super) fn create(user_root: &Path) -> std::io::Result<Self> {
        Self::create_in(&user_root.join(paths::CACHE).join(STAGING_DIR))
    }

    pub(super) fn create_in(root: &Path) -> std::io::Result<Self> {
        std::fs::create_dir_all(root)?;
        let dir = tempfile::Builder::new()
            .prefix(TEMP_DIR_PREFIX)
            .tempdir_in(root)?;
        let path = dir.path().join(ARCHIVE_FILE);
        Ok(Self { _dir: dir, path })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

/// 把 2xx 响应体流式写进临时归档，返回写出的字节数；错误按 [`download_error`] 分流。
pub(super) async fn download_response(
    response: reqwest::Response,
    archive: &TempArchive,
    max_archive_bytes: u64,
) -> Result<u64, ZipInstallError> {
    response_to_file(response, archive.path(), max_archive_bytes)
        .await
        .map_err(download_error)
}

/// 下载失败分流：超限是包本身不合规，给 `SKILL_INSTALL_ARCHIVE_TOO_LARGE`（与改前整包读入后
/// 解包时报的码一致）；网络中断、空响应、写盘失败沿用调用方的域错误。
pub(super) fn download_error(error: SkillInstallError) -> ZipInstallError {
    match error {
        SkillInstallError::ArchiveTooLarge => ZipInstallError::Package(error),
        SkillInstallError::Io(io) => {
            ZipInstallError::Operation(format!("写入下载临时文件失败: {io}"))
        }
        other => ZipInstallError::Operation(format!("读取下载内容失败或响应体为空: {other}")),
    }
}

/// 在阻塞线程池里对临时归档跑 `work`（解包、落盘、原子换入）。`archive` 随闭包移入，
/// 无论成功、失败还是 panic 都在阻塞线程上删除；任务 panic / 被取消时经 `on_abort`
/// 转成调用方的域错误，不把 panic 传到命令层。
pub(super) async fn run_blocking<T, F>(
    archive: TempArchive,
    on_abort: impl FnOnce(String) -> SerializableError,
    work: F,
) -> Result<T, SerializableError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, SerializableError> + Send + 'static,
{
    let joined = tokio::task::spawn_blocking(move || {
        let result = work(archive.path());
        drop(archive);
        result
    })
    .await;
    joined.unwrap_or_else(|error| Err(on_abort(format!("解包任务异常中止: {error}"))))
}

/// 市场安装：2xx 响应体流式落临时归档（`LOCAL_INSTALL` 压缩包上限），再在阻塞线程里从文件
/// 原子解包到 `dest`。步骤名沿用改前的 `skill_marketplace_install.*`；包不合规（含下载超限）
/// 给 `SKILL_INSTALL_*` 码，旧本地副本与临时文件的处理见模块顶部。
#[cfg_attr(feature = "me", allow(dead_code))] // 只给 Skill 市场用，StablEdge Me 已剥（3.12）
pub(super) async fn install_marketplace_archive(
    user_root: &Path,
    response: reqwest::Response,
    dest: PathBuf,
) -> Result<(), SerializableError> {
    let archive = TempArchive::create(user_root)
        .map_err(|e| marketplace_err("skill_marketplace_install.temp_file", e))?;
    let max_archive_bytes = StagingLimits::LOCAL_INSTALL.max_archive_bytes;
    download_response(response, &archive, max_archive_bytes)
        .await
        .map_err(|e| {
            e.into_command_error(|m| marketplace_err("skill_marketplace_install.download_read", m))
        })?;
    let step = "skill_marketplace_install.extract";
    run_blocking(
        archive,
        |m| marketplace_err(step, m),
        move |path| extract_zip_file_atomic_or(path, &dest, step, marketplace_err),
    )
    .await
}

#[cfg(test)]
#[path = "remote_archive_tests.rs"]
mod tests;
