//! 可写根包住受保护目录时的遮挡（仅 Windows）。
//!
//! 本机实测（0.4.5 前）：AppContainer 的访问检查完全不认指名包 SID 的拒绝 ACE——在文件上先拒
//! `FILE_READ_DATA` 再允许读，显式、继承两种写法、有无 `OWNER RIGHTS` 都试过，真实 AppContainer
//! 进程照样读得到。所以遮挡不再加拒绝 ACE，而是让受保护目录 P 不继承可写根上的授权：
//!
//! - 受保护目录 P：断开继承（见 `windows_acl_detach`：继承来的 ACE 复制成显式的，只丢 AppContainer
//!   / 能力 SID 的继承允许，置保护位）。本次 SID 在 P 及子树上于是没有任何允许，读写都被拒。
//!   应用数据类再给 P 本身放行 [`PASSAGE`]（只作用于 P，不继承），落在 P 里的运行根才能逐级 stat；
//!   安装目录类给 P 及子树授 [`INSTALL_READ`]（读 + 执行，可继承），只拒写。
//!   P 不存在时先建出来再断开，免得脚本抢先在原位置造一个同名目录。
//! - 落在应用数据类 P 里的运行根（只读 / 可执行 / 可写 / 临时根、程序本身）：P 与运行根之间
//!   的各级目录放行 [`PASSAGE`]（只作用于本目录）。运行根自己的显式授权不受 P 断开影响，照常可用。
//! - 不再锁可写根到 P 的链：所有授权掩码都不含 `DELETE` / `FILE_DELETE_CHILD`（见 [`NEVER_GRANTED`]，
//!   测试逐个核对），脚本本来就改不了名、删不掉 P 的任何一级上级（真起 AppContainer 核实）。
//!
//! 顺序（0.4.5 起）：先断开 P，再铺工作区的持久授权和本次运行的授权，最后恢复。反过来先授权再断开时，
//! 授权已经铺进 P 的子树，快路径只改 P 一层就挡不住。身份固定后并发运行共用 SID，P / 通道上的允许
//! ACE 按（SID，路径，掩码，是否可继承）引用计数（`windows_run_grants`），最后一个走时才删。
//!
//! 结束时由 [`ProtectedMaskGuard::finish`] 先按引用计数删自己加的允许 ACE，再按引用计数恢复 P 的
//! 继承；恢复失败返回 `SandboxError::AclRestore`（残留标记留着，下次启动再恢复）。每次读改写都先持
//! 可写根的锁、再持目标路径的锁，与别的运行在同一可写根上的整树授权 / 撤销串行。任何一步失败都
//! fail closed（`SandboxError::Setup`），已做的由 guard 撤回。

use super::protected::{ContainedProtected, ProtectedKind};
use super::windows_acl::with_path_acl_lock;
use super::windows_acl_detach::{detach, release, DetachContext};
use super::windows_acl_edit::{add_entries, strip_entries, ACCESS_ALLOWED_ACE_TYPE};
use super::windows_run_grants::{acquire_entry, release_entry, EntryKey};
use super::{SandboxError, SandboxPolicy};
use rappct::sid::AppContainerSid;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;
use windows::Win32::Security::Authorization::{ACCESS_MODE, GRANT_ACCESS};
use windows::Win32::Security::{
    ACE_FLAGS, CONTAINER_INHERIT_ACE, NO_INHERITANCE, OBJECT_INHERIT_ACE,
    SUB_CONTAINERS_AND_OBJECTS_INHERIT,
};
use windows::Win32::Storage::FileSystem::{
    DELETE, FILE_DELETE_CHILD, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_READ_ATTRIBUTES,
    FILE_TRAVERSE, SYNCHRONIZE,
};

/// 通往运行根的各级目录（及应用数据类 P 本身）放行的权限：读属性、遍历（同步句柄顺带要 SYNCHRONIZE）。
pub(super) const PASSAGE: u32 = FILE_READ_ATTRIBUTES.0 | FILE_TRAVERSE.0 | SYNCHRONIZE.0;
/// 安装目录类 P 及子树授予的权限：读 + 执行。
pub(super) const INSTALL_READ: u32 = FILE_GENERIC_READ.0 | FILE_GENERIC_EXECUTE.0;
/// 任何授权掩码都不许带的位：带了脚本就能把 P 或它的上级改名挪走、再原地造假目录。
pub(super) const NEVER_GRANTED: u32 = DELETE.0 | FILE_DELETE_CHILD.0;
/// 本目录及全部后代。
pub(super) const THIS_AND_DESCENDANTS: ACE_FLAGS = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
/// 可继承位：带任一位的 ACE 会被铺到子树。
const INHERITABLE_BITS: u32 = CONTAINER_INHERIT_ACE.0 | OBJECT_INHERIT_ACE.0;

/// 计时日志的阶段；日志只写耗时和路径个数，不写路径原文。
#[derive(Debug, Clone, Copy)]
pub(super) enum AclStage {
    WritableGrant,
    ProtectedMask,
    ProtectedUnmask,
    Revoke,
}

pub(super) fn log_acl_timing(stage: AclStage, started: Instant, paths: usize) {
    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    tracing::info!(stage = ?stage, elapsed_ms, paths, "sandbox acl timing");
}

/// 遮挡计划：都是规范化后的真实路径；值里带着所属的可写根（加锁用）。
#[derive(Debug, Default)]
pub(super) struct MaskPlan {
    pub protected: BTreeMap<PathBuf, (ProtectedKind, PathBuf)>,
    pub passage: BTreeMap<PathBuf, PathBuf>,
}

pub(super) fn plan(masked: &[ContainedProtected], run_roots: &[&Path]) -> MaskPlan {
    let mut plan = MaskPlan::default();
    for item in masked {
        let entry = plan
            .protected
            .entry(item.path.clone())
            .or_insert((item.kind, item.writable_root.clone()));
        if item.kind == ProtectedKind::AppData {
            entry.0 = ProtectedKind::AppData;
        }
    }
    for item in masked {
        if plan.protected[&item.path].0 != ProtectedKind::AppData {
            continue;
        }
        for root in run_roots {
            for dir in item.passage_to(root).unwrap_or_default() {
                plan.passage
                    .entry(dir)
                    .or_insert(item.writable_root.clone());
            }
        }
    }
    plan
}

/// 断开继承之后在 P 上给本次 SID 加的允许 ACE（访问模式、掩码、继承标志）。
pub(super) fn protected_entries(kind: ProtectedKind) -> Vec<(ACCESS_MODE, u32, ACE_FLAGS)> {
    match kind {
        ProtectedKind::AppData => vec![(GRANT_ACCESS, PASSAGE, NO_INHERITANCE)],
        ProtectedKind::Install => vec![(GRANT_ACCESS, INSTALL_READ, THIS_AND_DESCENDANTS)],
    }
}

/// 按计划遮挡；返回的 guard 由调用方 [`ProtectedMaskGuard::finish`]（drop 兜底）撤回。
pub(super) fn mask_protected(
    sid: &AppContainerSid,
    masked: &[ContainedProtected],
    policy: &SandboxPolicy,
    program: &Path,
    context: DetachContext,
) -> Result<ProtectedMaskGuard, SandboxError> {
    let mut guard = ProtectedMaskGuard::new(sid.as_string(), context);
    if masked.is_empty() {
        return Ok(guard);
    }
    let started = Instant::now();
    let mut run_roots: Vec<&Path> = vec![program, policy.temp_root.as_path()];
    run_roots.extend(program.parent());
    for roots in [
        &policy.readonly_roots,
        &policy.executable_roots,
        &policy.writable_roots,
    ] {
        run_roots.extend(roots.iter().map(PathBuf::as_path));
    }
    if let Err(error) = guard.apply(&plan(masked, &run_roots)) {
        // 恢复失败比建不起来更要紧：先报它（残留标记已留）。
        guard.finish()?;
        return Err(error);
    }
    log_acl_timing(AclStage::ProtectedMask, started, guard.len());
    Ok(guard)
}

/// 本次运行断开过的 P 与加过的允许 ACE；结束时撤回（见模块文档）。
pub(super) struct ProtectedMaskGuard {
    sid: String,
    context: DetachContext,
    /// (可写根, 受保护目录)：已断开继承（或已加一次引用）。
    detached: Vec<(PathBuf, PathBuf)>,
    /// (可写根, 目录, 引用计数键)：本次 SID 的显式允许；可继承的撤销要铺整棵子树。
    granted: Vec<(PathBuf, PathBuf, EntryKey)>,
}

impl ProtectedMaskGuard {
    pub(super) fn new(sid: &str, context: DetachContext) -> Self {
        Self {
            sid: sid.to_owned(),
            context,
            detached: Vec::new(),
            granted: Vec::new(),
        }
    }

    fn len(&self) -> usize {
        self.detached.len() + self.granted.len()
    }

    /// 先断开全部 P，再加允许；每做成一步就记下来。中途失败返回 Setup，已做的由调用方撤回。
    pub(super) fn apply(&mut self, plan: &MaskPlan) -> Result<(), SandboxError> {
        for (path, (_, root)) in &plan.protected {
            std::fs::create_dir_all(path).map_err(|_| SandboxError::Setup)?;
            with_root_lock(root, path, || detach(&self.context, path))?;
            self.detached.push((root.clone(), path.clone()));
        }
        let sid = self.sid.clone();
        let protected = plan.protected.iter().flat_map(|(path, (kind, root))| {
            protected_entries(*kind)
                .into_iter()
                .map(move |entry| (path, root, entry))
        });
        let passages = plan
            .passage
            .iter()
            .map(|(path, root)| (path, root, (GRANT_ACCESS, PASSAGE, NO_INHERITANCE)));
        for (path, root, entry) in protected.chain(passages) {
            let propagate = entry.2 .0 & INHERITABLE_BITS != 0;
            let key: EntryKey = (sid.clone(), path.clone(), entry.1, propagate);
            with_root_lock(root, path, || {
                acquire_entry(&key, || add_entries(path, &sid, &[entry], propagate))
            })
            .map_err(|_| SandboxError::Setup)?;
            self.granted.push((root.clone(), path.clone(), key));
        }
        Ok(())
    }

    /// 撤回并报告恢复结果；恢复失败返回 `AclRestore`。
    pub(super) fn finish(mut self) -> Result<(), SandboxError> {
        self.unmask()
    }

    /// 先删允许 ACE（失败只记日志：SID 随 profile 删除即失效），再逐个释放 P；可重入（做过就清空）。
    fn unmask(&mut self) -> Result<(), SandboxError> {
        let granted = std::mem::take(&mut self.granted);
        let detached = std::mem::take(&mut self.detached);
        if granted.is_empty() && detached.is_empty() {
            return Ok(());
        }
        let started = Instant::now();
        for (root, path, key) in granted.iter().rev() {
            let propagate = key.3;
            let remove = if propagate {
                is_allow_ace
            } else {
                is_local_allow_ace
            };
            let result = with_root_lock(root, path, || {
                if release_entry(key) {
                    strip_entries(path, &self.sid, remove, propagate)
                } else {
                    Ok(())
                }
            });
            if let Err(error) = result {
                tracing::warn!(%error, "failed to remove sandbox protected-dir allow ACE");
            }
        }
        let mut outcome = Ok(());
        for (root, path) in detached.iter().rev() {
            if let Err(error) = with_root_lock(root, path, || release(&self.context, path)) {
                outcome = Err(error);
            }
        }
        log_acl_timing(
            AclStage::ProtectedUnmask,
            started,
            granted.len() + detached.len(),
        );
        outcome
    }
}

impl Drop for ProtectedMaskGuard {
    fn drop(&mut self) {
        // 正常路径已由 finish 清空；这里只兜底 panic / 提前返回，失败已在 release 里记日志、留标记。
        let _ = self.unmask();
    }
}

/// 先持可写根的锁、再持目标路径的锁。锁总是「可写根先、它的后代后」，两个线程不会互等成环。
pub(super) fn with_root_lock<T>(root: &Path, path: &Path, job: impl FnOnce() -> T) -> T {
    if root == path {
        return with_path_acl_lock(path, job);
    }
    with_path_acl_lock(root, || with_path_acl_lock(path, job))
}

/// 可继承的允许（安装目录类 P 上的读 + 执行）：连同子树一起撤。
fn is_allow_ace(ace_type: u8, _ace_flags: u8) -> bool {
    ace_type == ACCESS_ALLOWED_ACE_TYPE
}

/// 只作用于本目录的允许（通道、应用数据类 P 上的放行）；同一目录上别的根授的可继承 ACE 不误删。
fn is_local_allow_ace(ace_type: u8, ace_flags: u8) -> bool {
    ace_type == ACCESS_ALLOWED_ACE_TYPE && u32::from(ace_flags) & INHERITABLE_BITS == 0
}

#[cfg(test)]
#[path = "windows_acl_test_support.rs"]
pub(super) mod test_support;

#[cfg(test)]
#[path = "windows_acl_deny_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "windows_detach_tests.rs"]
mod detach_tests;

#[cfg(test)]
#[path = "windows_mask_tests.rs"]
mod appcontainer_tests;

#[cfg(test)]
#[path = "windows_detach_e2e_tests.rs"]
mod detach_e2e_tests;

#[cfg(test)]
#[path = "windows_detach_failure_e2e_tests.rs"]
mod detach_failure_e2e_tests;

#[cfg(test)]
#[path = "windows_grant_e2e_tests.rs"]
mod grant_e2e_tests;
