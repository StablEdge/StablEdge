//! 断开受保护目录 P 的继承（仅 Windows），供 `windows_acl_deny` 遮挡用。
//!
//! 本机实测：AppContainer 的访问检查不认指名包 SID 的拒绝 ACE（显式、继承、先拒后允都一样，
//! 读照样成功），所以遮挡不能靠「给本次 SID 加拒绝」。改为让 P 不再继承可写根上的授权：
//!
//! - [`detach`]：读出 P 的整份 DACL；显式 ACE 原样保留，继承来的 ACE 去掉 `INHERITED_ACE` 位后
//!   复制成显式 ACE（继承标志、掩码、SID 逐字节不变，P 的子树照旧从它们继承），只丢掉「允许型、
//!   SID 颁发机构为 15（AppContainer / 能力 SID）」的继承 ACE；然后置 `SE_DACL_PROTECTED` 整份写回。
//!   用户、SYSTEM、管理员等的权限一条不少，主程序、sidecar、WebView2（都以用户身份运行）照常读写。
//! - [`release`]：同一 P 被几次运行共用时按引用计数，最后一个走时才恢复：删掉复制出来的那几条，
//!   去掉保护位整份写回，父目录的可继承 ACE 重新流进来并铺到子树，DACL 与断开前逐项一致。
//! - 快路径（0.4.5 起的默认）：断开和恢复都只改 P 这一层（`SetFileSecurityW`），不遍历 P 的子树。
//!   断开前把 P 的整份 DACL 和父目录指纹记进残留标记；恢复时父目录指纹没变、P 的显式 ACE 也没被
//!   别人改过，就把原 DACL 原样写回（控制字带 AUTO_INHERIT_REQ，逐字节一致，父目录期间新增的
//!   AppContainer 可继承 ACE 不会被拉进 P）；否则退回整树恢复。P 的子项上物理存着的继承 ACE 不动，
//!   所以启动脚本前由 `windows_mask_verify` 核验 P 及其直接子项，发现越权的继承 ACE 就先清掉。
//! - P 本来就是断开继承的（用户自己设的）：不动它，也不留记录，恢复时也不碰。
//! - 断开之前先在数据根下写残留标记（`windows_detach_journal`），恢复成功才删；进程被强杀或恢复
//!   失败时标记留着，下次启动由 [`recover_on_startup`] 再恢复一次，下次运行遇到时直接接管。
//!   只认「仍是保护态且复制的 ACE 一条不缺」的记录，对不上就只删记录、不碰 DACL。
//!
//! 调用方持 `windows_acl::with_path_acl_lock`（P 的锁）；进程内注册表的读改都在锁内。

use super::windows_acl::with_path_acl_lock;
use super::windows_acl_image::{
    detached_aces, is_protected, read_image, without_copies, write_aces, AceWriter, Inheritance,
};
use super::windows_detach_journal::{Entry, Journal};
use super::SandboxError;
use restore_dacl::{parent_fingerprint, restore, RestoreError};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// 按断开前的 DACL 映像恢复继承（快路径 / 整树）。
#[path = "windows_acl_detach_restore.rs"]
mod restore_dacl;

/// 残留标记目录名（在数据根下）。
const JOURNAL_DIR_NAME: &str = "sandbox-detach";
/// 持久授权登记目录名（在数据根下，见 `windows_grant_store`）。
pub(super) const GRANTS_DIR_NAME: &str = "sandbox-grants";
/// 恢复失败写进日志和错误里的码。
pub(super) const RESTORE_FAILED_LOG_CODE: &str = "SANDBOX_ACL_RESTORE_FAILED";

/// 断开 / 恢复要用的外部依赖：残留标记目录、恢复时的写盘函数（测试可换成失败桩），
/// 以及持久授权登记目录（测试里跟着临时目录走，不碰真实数据根）。
#[derive(Clone)]
pub(super) struct DetachContext {
    journal: Journal,
    restore_writer: AceWriter,
    grants_dir: PathBuf,
}

impl DetachContext {
    /// 生产配置：标记放数据根（应用数据类受保护目录，脚本伪造不了），恢复走真实写盘。
    pub(super) fn production() -> Self {
        Self::at_data_root(&crate::storage::data_root::config_dir())
    }

    /// 与生产同样的布局，数据根由调用方给（卸载程序用系统数据根，不受 e2e 覆盖影响）。
    pub(super) fn at_data_root(root: &Path) -> Self {
        Self {
            journal: Journal::new(root.join(JOURNAL_DIR_NAME)),
            restore_writer: write_aces,
            grants_dir: root.join(GRANTS_DIR_NAME),
        }
    }

    /// 标记放 `journal_dir`，授权登记放它下面的 `sandbox-grants/`（测试用临时目录和失败桩；
    /// 生产与卸载走 `production` / `at_data_root`）。
    #[cfg(test)]
    pub(super) fn new(journal_dir: PathBuf, restore_writer: AceWriter) -> Self {
        Self {
            grants_dir: journal_dir.join(GRANTS_DIR_NAME),
            journal: Journal::new(journal_dir),
            restore_writer,
        }
    }

    pub(super) fn grants_dir(&self) -> &Path {
        &self.grants_dir
    }

    #[cfg(test)]
    pub(super) fn journal(&self) -> &Journal {
        &self.journal
    }
}

/// 本进程里正被遮挡的 P：引用计数，以及由我们断开时的记录（`None` = 用户自己断开的）。
struct Held {
    count: usize,
    copies: Option<Entry>,
}

static HELD: Mutex<Option<HashMap<PathBuf, Held>>> = Mutex::new(None);

fn registry() -> MutexGuard<'static, Option<HashMap<PathBuf, Held>>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn hold(path: &Path, copies: Option<Entry>) {
    registry()
        .get_or_insert_with(HashMap::new)
        .insert(path.to_path_buf(), Held { count: 1, copies });
}

fn is_held(path: &Path) -> bool {
    registry()
        .get_or_insert_with(HashMap::new)
        .contains_key(path)
}

/// 本进程里共用 `path` 的运行数（测试核对引用计数用）。
#[cfg(test)]
pub(super) fn holders(path: &Path) -> usize {
    registry()
        .get_or_insert_with(HashMap::new)
        .get(path)
        .map_or(0, |held| held.count)
}

/// 断开 `path` 的继承（或给已断开的加一次引用）。失败返回 `Setup`，DACL 尽量恢复原样。
pub(super) fn detach(context: &DetachContext, path: &Path) -> Result<(), SandboxError> {
    if let Some(held) = registry().get_or_insert_with(HashMap::new).get_mut(path) {
        held.count += 1;
        return Ok(());
    }
    let image = read_image(path).map_err(|_| SandboxError::Setup)?;
    if let Some(entry) = context.journal.load(path) {
        if is_protected(&image) && without_copies(&image.aces, &entry.copies).is_some() {
            // 上次被强杀或恢复失败留下的：本来就要断开，直接接管，结束时一并恢复。
            hold(path, Some(entry));
            return Ok(());
        }
        context
            .journal
            .remove(path)
            .map_err(|_| SandboxError::Setup)?;
    }
    if is_protected(&image) {
        hold(path, None);
        return Ok(());
    }
    let (aces, copies) = detached_aces(&image);
    let entry = Entry {
        copies,
        parent_fingerprint: parent_fingerprint(path),
        original: Some(image.clone()),
    };
    context
        .journal
        .store(path, &entry)
        .map_err(|_| SandboxError::Setup)?;
    let local = Inheritance::DetachedLocal {
        control: image.control,
    };
    if let Err(error) = write_aces(path, image.revision, &aces, local) {
        tracing::warn!(%error, "failed to detach sandbox protected-dir inheritance");
        match restore(path, &entry, write_aces) {
            Ok(()) => {
                let _ = context.journal.remove(path);
            }
            Err(failure) => tracing::warn!(
                code = RESTORE_FAILED_LOG_CODE,
                error = ?failure,
                "sandbox protected-dir inheritance not restored; marker kept"
            ),
        }
        return Err(SandboxError::Setup);
    }
    hold(path, Some(entry));
    Ok(())
}

/// 去掉一次引用；最后一个走时恢复继承。恢复失败返回 `AclRestore`，记脱敏日志（不写路径），
/// 写盘失败时保留残留标记。
pub(super) fn release(context: &DetachContext, path: &Path) -> Result<(), SandboxError> {
    let copies = {
        let mut guard = registry();
        let map = guard.get_or_insert_with(HashMap::new);
        let Some(held) = map.get_mut(path) else {
            return Ok(());
        };
        held.count = held.count.saturating_sub(1);
        if held.count > 0 {
            return Ok(());
        }
        map.remove(path).and_then(|held| held.copies)
    };
    let Some(copies) = copies else {
        return Ok(());
    };
    match restore(path, &copies, context.restore_writer) {
        Ok(()) => {
            if let Err(error) = context.journal.remove(path) {
                tracing::warn!(%error, "failed to remove sandbox detach marker");
            }
            Ok(())
        }
        Err(RestoreError::Modified) => {
            tracing::warn!(
                code = RESTORE_FAILED_LOG_CODE,
                "sandbox protected-dir ACL changed during the run; left as is"
            );
            let _ = context.journal.remove(path);
            Err(SandboxError::AclRestore)
        }
        Err(RestoreError::Write(error)) => {
            tracing::warn!(
                code = RESTORE_FAILED_LOG_CODE,
                %error,
                "sandbox protected-dir inheritance not restored; marker kept for next startup"
            );
            Err(SandboxError::AclRestore)
        }
    }
}

/// 按残留标记逐个恢复（P 正被本进程的运行占用时跳过，由那次运行收尾）。
/// 返回（恢复成功数，仍失败、标记保留数）。
pub(super) fn recover(journal: &Journal, writer: AceWriter) -> (usize, usize) {
    let (mut restored, mut failed) = (0, 0);
    for (path, entry) in journal.entries() {
        if !path.exists() {
            let _ = journal.remove(&path);
            continue;
        }
        let outcome = with_path_acl_lock(&path, || {
            (!is_held(&path)).then(|| restore(&path, &entry, writer))
        });
        match outcome {
            None => {}
            Some(Ok(())) => {
                let _ = journal.remove(&path);
                restored += 1;
            }
            Some(Err(RestoreError::Modified)) => {
                tracing::warn!(
                    code = RESTORE_FAILED_LOG_CODE,
                    "stale sandbox detach marker dropped; ACL changed since"
                );
                let _ = journal.remove(&path);
            }
            Some(Err(RestoreError::Write(error))) => {
                tracing::warn!(code = RESTORE_FAILED_LOG_CODE, %error, "sandbox detach recovery failed");
                failed += 1;
            }
        }
    }
    (restored, failed)
}

/// 启动时恢复上次留下的断开继承。
pub(super) fn recover_on_startup() {
    recover_in(&DetachContext::production());
}

/// 按 `context` 的残留标记恢复（启动时、卸载清理时）；返回仍失败的个数。
pub(super) fn recover_in(context: &DetachContext) -> usize {
    let (restored, failed) = recover(&context.journal, write_aces);
    if restored + failed > 0 {
        tracing::info!(restored, failed, "sandbox detach markers processed");
    }
    failed
}
