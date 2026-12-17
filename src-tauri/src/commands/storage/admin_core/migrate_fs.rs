//! 迁移的文件系统部分：目标校验、复制核对、失败撤回、旧目录收尾。全是阻塞 I/O，异步入口放进
//! `spawn_blocking`；同步主体单独留着，单测直接调（复制函数可注入，用来模拟复制到一半失败）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::user_config::reject_legacy_shared_kb_target;
use std::path::{Path, PathBuf};

use super::super::io::{copy_dir_recursive, is_nested_migration, walk_dir_size};
use super::super::types::{codes as storage_codes, storage_err};
use super::codes;
use super::MigrateKind;

/// 知识库旧目录改名后的后缀：`<旧目录名>.stabledge-bak-<本地时间>`（见 `docs/data-lifecycle.md`）。
pub(super) const BACKUP_SUFFIX: &str = ".stabledge-bak-";
/// 备份目录名里的时间格式。
const BACKUP_STAMP_FORMAT: &str = "%Y%m%d-%H%M%S";
/// 错误定位前缀。
const OP: &str = "storage_migrate";

/// 目标前置校验，调用方已排除「路径未变更」，必须在建目标目录之前做：
/// - 知识库不得迁到旧整机共享目录；插件数据不受此限。
/// - 目标与源互相嵌套（解析符号链接、目录联接后）一律拒，免得复制递归进自己、或删旧目录时连新目录一起删。
/// - 目标存在就必须是空目录：失败时撤回才不会碰到用户原有的文件。
pub(super) fn check_target(
    old_path: &Path,
    new_dir: &Path,
    kind: MigrateKind,
) -> CommandResult<()> {
    if kind == MigrateKind::KnowledgeBase {
        reject_legacy_shared_kb_target(new_dir)
            .map_err(|reason| SerializableError::new(storage_codes::STORAGE_OP_FAILED, reason))?;
    }
    if is_nested_migration(old_path, new_dir) {
        return Err(SerializableError::new(
            codes::STORAGE_MIGRATE_TARGET_NESTED,
            format!("{OP}.check_target: nested source {old_path:?} and target {new_dir:?}"),
        ));
    }
    if !is_empty_or_absent(new_dir).map_err(|e| storage_err(&format!("{OP}.read_target"), e))? {
        return Err(SerializableError::new(
            codes::STORAGE_MIGRATE_TARGET_NOT_EMPTY,
            format!("{OP}.check_target: target {new_dir:?} is not empty"),
        ));
    }
    Ok(())
}

/// 目录不存在，或存在且里面什么都没有。存在但不是目录算「不空」。
pub(super) fn is_empty_or_absent(dir: &Path) -> std::io::Result<bool> {
    match std::fs::metadata(dir) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error),
        Ok(meta) if !meta.is_dir() => Ok(false),
        Ok(_) => Ok(std::fs::read_dir(dir)?.next().is_none()),
    }
}

/// 本次迁移的目标目录，以及它是不是这次新建的（撤回时新建的整个删，原本就有的空目录只清空）。
#[derive(Debug, Clone)]
pub(super) struct Target {
    pub dir: PathBuf,
    pub created: bool,
}

/// 建目标目录并记下是不是新建的。
pub(super) fn prepare_target(new_dir: &Path) -> CommandResult<Target> {
    let created = !new_dir.exists();
    std::fs::create_dir_all(new_dir).map_err(|e| storage_err(&format!("{OP}.mkdir_new"), e))?;
    Ok(Target {
        dir: new_dir.to_path_buf(),
        created,
    })
}

/// 撤回本次复制：新建的目标整个删掉，原本就有的空目录清空。失败只记 warn（主错误照样回给调用方）。
pub(super) fn rollback_target(target: &Target) {
    let result = if target.created {
        std::fs::remove_dir_all(&target.dir)
    } else {
        clear_dir(&target.dir)
    };
    if let Err(error) = result {
        tracing::warn!(target = ?target.dir, %error, "storage_migrate rollback left files behind");
    }
}

fn clear_dir(dir: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            std::fs::remove_dir_all(&path)?;
        } else {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

/// 复制函数的形状（生产用 [`copy_dir_recursive`]，单测注入会失败的版本）。
pub(super) type CopyFn = fn(&Path, &Path) -> std::io::Result<u64>;

/// 复制并核对大小（同步主体）。失败时不撤回，由调用方统一撤回。
pub(super) fn copy_verify_blocking(
    src: &PathBuf,
    dst: &PathBuf,
    copy: CopyFn,
) -> CommandResult<u64> {
    if !(src.exists() && src.is_dir()) {
        return Ok(0);
    }
    let moved = copy(src, dst).map_err(|e| storage_err(&format!("{OP}.copy"), e))?;
    let (old_size, _) = walk_dir_size(src).unwrap_or((0, 0));
    let (new_size, _) = walk_dir_size(dst).unwrap_or((0, 0));
    if new_size < old_size {
        return Err(SerializableError::new(
            codes::STORAGE_MIGRATE_VERIFY_FAILED,
            format!("{OP}.verify: target {new_size} bytes < source {old_size} bytes"),
        ));
    }
    Ok(moved)
}

/// 复制 + 核对放进 blocking 线程池；返回复制的文件数。
pub(super) async fn copy_and_verify(src: PathBuf, dst: PathBuf) -> CommandResult<u64> {
    // 源目录下若有 user.db，池里开着的连接会让复制读到未 checkpoint 的半截库。
    crate::storage::db::user_db_pool::evict(&src);
    tokio::task::spawn_blocking(move || copy_verify_blocking(&src, &dst, copy_dir_recursive))
        .await
        .map_err(|e| storage_err(&format!("{OP}.join"), e))?
}

/// 旧目录的去向：知识库改名成备份留着（用户自己确认没问题再删），插件数据照旧删掉。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct Retired {
    /// 知识库旧目录改名后的路径。
    pub backup_path: Option<PathBuf>,
    /// 没能改名 / 删除、原样留在原处的旧目录。
    pub left: Option<PathBuf>,
}

/// `<旧目录>` 同级的备份路径。
pub(super) fn backup_path_for(old_path: &Path, stamp: &str) -> PathBuf {
    let name = old_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    old_path.with_file_name(format!("{name}{BACKUP_SUFFIX}{stamp}"))
}

/// 配置已回写成功后处理旧目录（同步主体）；失败只降级成 `left`，不让整次迁移报错。
pub(super) fn retire_blocking(old_path: &Path, kind: MigrateKind, stamp: &str) -> Retired {
    if !(old_path.exists() && old_path.is_dir()) {
        return Retired::default();
    }
    let result = match kind {
        MigrateKind::KnowledgeBase => {
            let backup = backup_path_for(old_path, stamp);
            if backup.exists() {
                Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists))
            } else {
                std::fs::rename(old_path, &backup).map(|()| Some(backup))
            }
        }
        MigrateKind::PluginData => std::fs::remove_dir_all(old_path).map(|()| None),
    };
    match result {
        Ok(backup_path) => Retired {
            backup_path,
            left: None,
        },
        Err(error) => {
            tracing::warn!(old = ?old_path, %error, "storage_migrate old directory left in place");
            Retired {
                backup_path: None,
                left: Some(old_path.to_path_buf()),
            }
        }
    }
}

/// [`retire_blocking`] 的异步入口。
pub(super) async fn retire_old_dir(old_path: &Path, kind: MigrateKind) -> Retired {
    // 迁移期间又借出过的连接也要关掉，否则 Windows 上改不了名、删不掉旧目录里的 user.db。
    crate::storage::db::user_db_pool::evict(old_path);
    let stamp = chrono::Local::now().format(BACKUP_STAMP_FORMAT).to_string();
    let old = old_path.to_path_buf();
    tokio::task::spawn_blocking(move || retire_blocking(&old, kind, &stamp))
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "storage_migrate retire join failed");
            Retired {
                backup_path: None,
                left: Some(old_path.to_path_buf()),
            }
        })
}
