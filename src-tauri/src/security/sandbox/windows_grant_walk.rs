//! 持久授权的整树遍历（仅 Windows）：铺授权、撤授权、清越权继承 ACE 三种模式共用。
//!
//! 不用 `SetNamedSecurityInfoW` / `TreeSetNamedSecurityInfoW` 铺子树：前者每次都把整棵子树重算一遍，
//! 后者会把子树里所有受保护目录（含用户自己断开继承的）的保护位一并去掉（本机实测，0.4.5 前方案
//! 被推翻）。这里逐个对象只改这一层（`SetFileSecurityW`），自己决定要不要下钻：
//!
//! - 铺（`Grant`）：根上放一条本 SID 的显式可继承允许，后代放与系统自动继承一致的继承副本；遇到
//!   受保护的后代（用户断开的、正被遮挡的 P）不改也不下钻，它们本来就不该从工作区继承。
//! - 撤（`Revoke`）：删掉本 SID 的全部 ACE；受保护的后代照样下钻（可能是铺完之后才被断开的）。
//! - 清（`Strip`）：删掉 SID 在给定集合里的继承允许（遮挡核验发现 P 子树里有越权继承 ACE 时）。
//!
//! 联接、符号链接一律不跟（`is_symlink` 对名字代理型重解析点都为真），免得跳出工作区。读不到 DACL 的
//! 对象：铺 / 清不下钻（宁可少授），撤照样下钻（尽量撤干净）。每个对象检查一次 `should_stop`，
//! 取消后已改的对象保持原样，下次续铺时只读不写（幂等）。日志不写路径原文。

use super::windows_acl::PathAclLock;
use super::windows_acl_image::{is_protected, read_image, write_local};
use super::windows_grant_ace::{
    with_inherited_grant, with_root_grant, without_inherited_allows, without_sid,
};
use super::windows_identity::comparable;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// 报告里最多带的失败样本条数（只有错误文本，不含路径）。
const FAILURE_SAMPLE_LIMIT: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WalkMode {
    Grant { mask: u32 },
    Revoke,
    Strip,
}

impl WalkMode {
    /// 受保护的后代、读不到 DACL 的目录要不要继续往下走。
    fn descends_blocked(self) -> bool {
        matches!(self, Self::Revoke)
    }
}

pub(super) struct Walk<'a> {
    pub root: &'a Path,
    pub mode: WalkMode,
    /// `Grant` / `Revoke` 只用第一个；`Strip` 清掉其中任一个的继承允许。
    pub sids: &'a [Vec<u8>],
    /// 整棵跳过的子树（比较键，见 `windows_identity::comparable`）。
    pub exclude: &'a [String],
    /// 改写前要持 `PathAclLock` 的对象（比较键）；根总是持锁。别的运行只会在这些路径上读改写。
    pub locked: &'a [String],
    pub processed: &'a AtomicU64,
    pub should_stop: &'a dyn Fn() -> bool,
}

#[derive(Debug, Default)]
pub(super) struct WalkReport {
    pub processed: u64,
    pub changed: u64,
    pub failure_count: u64,
    pub failures: Vec<String>,
    pub cancelled: bool,
}

impl WalkReport {
    fn fail(&mut self, error: String) {
        self.failure_count += 1;
        if self.failures.len() < FAILURE_SAMPLE_LIMIT {
            self.failures.push(error);
        }
    }
}

pub(super) fn run(walk: &Walk<'_>) -> WalkReport {
    let mut report = WalkReport::default();
    let mut stack: Vec<(PathBuf, bool)> = vec![(walk.root.to_path_buf(), true)];
    while let Some((path, is_dir)) = stack.pop() {
        if (walk.should_stop)() {
            report.cancelled = true;
            break;
        }
        report.processed += 1;
        walk.processed.fetch_add(1, Ordering::Relaxed);
        let is_root = path.as_path() == walk.root;
        let descend = visit(walk, &path, is_root, is_dir, &mut report);
        if descend && is_dir {
            push_children(walk, &path, &mut stack, &mut report);
        }
    }
    report
}

/// 处理一个对象；返回是否下钻。
fn visit(
    walk: &Walk<'_>,
    path: &Path,
    is_root: bool,
    is_dir: bool,
    report: &mut WalkReport,
) -> bool {
    let key = comparable(path);
    let _lock = (is_root || walk.locked.contains(&key)).then(|| PathAclLock::acquire(path));
    let image = match read_image(path) {
        Ok(image) => image,
        Err(error) => {
            report.fail(error);
            return walk.mode.descends_blocked();
        }
    };
    if !is_root && is_protected(&image) && !walk.mode.descends_blocked() {
        return false;
    }
    let Some(sid) = walk.sids.first() else {
        return false;
    };
    let rewritten = match walk.mode {
        WalkMode::Grant { mask } if is_root => with_root_grant(&image.aces, sid, mask),
        WalkMode::Grant { mask } => with_inherited_grant(&image.aces, sid, mask, is_dir),
        WalkMode::Revoke => without_sid(&image.aces, sid),
        WalkMode::Strip => without_inherited_allows(&image.aces, walk.sids),
    };
    if let Some(aces) = rewritten {
        match write_local(path, image.control, image.revision, &aces) {
            Ok(()) => report.changed += 1,
            Err(error) => {
                report.fail(error);
                return walk.mode.descends_blocked();
            }
        }
    }
    true
}

fn push_children(
    walk: &Walk<'_>,
    dir: &Path,
    stack: &mut Vec<(PathBuf, bool)>,
    report: &mut WalkReport,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            report.fail(format!("read_dir: {error}"));
            return;
        }
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                report.fail(format!("read_dir entry: {error}"));
                continue;
            }
        };
        let Ok(file_type) = entry.file_type() else {
            report.fail("file_type".to_owned());
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if walk.exclude.contains(&comparable(&path)) {
            continue;
        }
        stack.push((path, file_type.is_dir()));
    }
}

#[cfg(test)]
#[path = "windows_grant_walk_tests.rs"]
mod tests;
