//! 子代理作用域结束时，把它记在作用域名下、但**已经写到工作树之外**的待审改动交给父对话。
//!
//! 子代理（作用域 id `worktree-*`）写原项目根下的路径时被改写到工作树，这些改动只在分支上，
//! 进父工作区要经 `integration_apply`，那一步会用父对话 id 自己记基线、登记批次，所以作用域里的
//! 这类记录直接丢弃：分支被放弃时父对话不会凭空多出待审项。作用域写到工作树之外的路径（没有被
//! 改写，已经落在用户磁盘上）则不同：丢掉就等于替用户「保留」了，所以迁到父对话目录。
//! 父对话对同一文件也有记录时只留一份基线：取记录得更早的那份（更接近原始状态），两边的过程累计相加。
//! 迁移只在同一个 `user_root`（同一账号）内进行，父对话必须是该账号 `user.db` 里的对话；
//! 父对话不在（已删除 / 别的账号）时只清理作用域记录，磁盘上的文件保持子代理写后的样子，
//! 效果与旧版整体 keep 相同。

use std::path::{Component, Path};

use super::changes::{entry_at, read_churn, thread_dir, Churn, Entry};
use super::constants::{BASELINE_FILE, CHURN_FILE, CREATED_MARKER, ORDER_FILE, ORIGIN_FILE};
use super::{is_single_segment, purge_thread, resolved_source, source_dir_name};
use crate::security::path_norm::strip_unc_prefix;
use crate::storage::db::{open_user_db, thread_workspace_binding, ThreadBinding};

/// 迁移时搬动的文件，标记（基线 / 新建）放最后：它在才算一条记录，中途失败不留半条。
const MOVED_FILES: [&str; 5] = [
    ORIGIN_FILE,
    CHURN_FILE,
    ORDER_FILE,
    BASELINE_FILE,
    CREATED_MARKER,
];

/// 一次交接的结果（只有计数，不含路径或内容）。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ScopeHandover {
    /// 迁到父对话的条目。
    pub moved: u32,
    /// 父对话已有同一文件更早的基线，保留父对话的、丢掉作用域的（过程累计并入父对话）。
    pub kept_parent: u32,
    /// 父对话也有记录，但作用域的基线更早：换成作用域的基线（过程累计相加）。
    pub replaced_parent: u32,
    /// 落在工作树里的条目：只在分支上，丢弃。
    pub inside_worktree: u32,
    /// 原路径读不出 / 不是绝对路径 / 搬动失败，跳过（记 warn）。
    pub skipped: u32,
}

/// 按组件比较是否落在 `root` 下：忽略 `\\?\` 前缀，Windows 上不分大小写，分隔符由 `Path` 统一。
fn within(child: &Path, root: &Path) -> bool {
    let mut rest = strip_unc_prefix(child).components();
    for expected in strip_unc_prefix(root).components() {
        let Some(actual) = rest.next() else {
            return false;
        };
        if !same_component(actual, expected) {
            return false;
        }
    }
    true
}

fn same_component(a: Component<'_>, b: Component<'_>) -> bool {
    if cfg!(windows) {
        a.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    } else {
        a == b
    }
}

/// 原样路径与规范化路径任一组合落在工作树里就算在里面：宁可少迁，也不给父对话造出分支上的改动。
fn inside_worktree(origin: &Path, worktree_dir: &Path) -> bool {
    let origins = [origin.to_path_buf(), resolved_source(origin)];
    let roots = [worktree_dir.to_path_buf(), resolved_source(worktree_dir)];
    origins
        .iter()
        .any(|o| roots.iter().any(|root| within(o, root)))
}

/// 父对话是不是本账号 `user.db` 里的对话；读库失败按「不是」处理。
fn parent_known(user_root: &Path, parent_thread_id: &str) -> bool {
    let binding =
        open_user_db(user_root).and_then(|conn| thread_workspace_binding(&conn, parent_thread_id));
    match binding {
        Ok(ThreadBinding::Missing) => false,
        Ok(_) => true,
        Err(error) => {
            tracing::warn!(target: "edit_cache", %error, "scope handover: parent lookup failed");
            false
        }
    }
}

fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.exists() {
        return Ok(());
    }
    // 同一 user_root 下 rename 保留修改时间（列表按基线落盘时间排序）；跨卷才退回复制。
    std::fs::rename(from, to).or_else(|_| std::fs::copy(from, to).map(drop))
}

fn move_entry(entry: &Entry, target_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(target_dir)?;
    for name in MOVED_FILES {
        move_file(&entry.dir.join(name), &target_dir.join(name))?;
    }
    Ok(())
}

fn add_churn(from: &Path, to: &Path) -> std::io::Result<()> {
    let (a, b) = (read_churn(from), read_churn(to));
    let sum = Churn {
        added: a.added.saturating_add(b.added),
        removed: a.removed.saturating_add(b.removed),
    };
    if sum == Churn::default() {
        return Ok(());
    }
    std::fs::write(to.join(CHURN_FILE), serde_json::to_vec(&sum)?)
}

/// 作用域的基线 / 新建标记换掉父对话的：先搬过去（rename 覆盖同名），再删另一种标记，中途失败也总有一份。
fn replace_marker(entry: &Entry, target_dir: &Path) -> std::io::Result<()> {
    let (mine, other) = if entry.dir.join(CREATED_MARKER).exists() {
        (CREATED_MARKER, BASELINE_FILE)
    } else {
        (BASELINE_FILE, CREATED_MARKER)
    };
    // 排序键跟着标记走（11-23）；作用域是没有键的旧记录时删掉父对话的键，退回按标记修改时间排。
    if entry.dir.join(ORDER_FILE).exists() {
        move_file(&entry.dir.join(ORDER_FILE), &target_dir.join(ORDER_FILE))?;
    } else {
        remove_if_present(&target_dir.join(ORDER_FILE))?;
    }
    move_file(&entry.dir.join(mine), &target_dir.join(mine))?;
    remove_if_present(&target_dir.join(other))?;
    if !target_dir.join(ORIGIN_FILE).exists() {
        move_file(&entry.dir.join(ORIGIN_FILE), &target_dir.join(ORIGIN_FILE))?;
    }
    Ok(())
}

fn remove_if_present(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// 父对话对同一文件已有记录：保留更早的基线，过程累计相加。返回是否换成了作用域的基线。
fn merge_into_parent(entry: &Entry, target_dir: &Path) -> std::io::Result<bool> {
    // 父对话的旁注读不出时它的记录本来就列不出来，按作用域的更早处理。先后按排序键比（11-23）。
    let scope_older =
        entry_at(target_dir.to_path_buf()).is_none_or(|parent| entry.order < parent.order);
    add_churn(&entry.dir, target_dir)?;
    if scope_older {
        replace_marker(entry, target_dir)?;
    }
    Ok(scope_older)
}

fn hand_over_entry(entry: &Entry, parent_dir: &Path, worktree_dir: &Path, out: &mut ScopeHandover) {
    let origin = Path::new(&entry.path);
    if !origin.is_absolute() {
        tracing::warn!(target: "edit_cache", path_len = entry.path.len(), "scope handover: origin not absolute, skipped");
        out.skipped += 1;
        return;
    }
    if inside_worktree(origin, worktree_dir) {
        out.inside_worktree += 1;
        return;
    }
    let target_dir = parent_dir.join(source_dir_name(origin));
    move_or_merge(entry, &target_dir, out);
    // rename 沿用作用域基线的修改时间，父对话这条记录的指纹不一定变。
    super::change_cache::forget(&target_dir);
    // 搬入 / 合并成功与否都按磁盘现状记一次：跨对话查找的索引只会多不会少。
    super::pending_index::note_entry(&target_dir);
}

/// 父对话已有同一文件的记录就合并，没有就整条搬过去。
fn move_or_merge(entry: &Entry, target_dir: &Path, out: &mut ScopeHandover) {
    if target_dir.join(BASELINE_FILE).exists() || target_dir.join(CREATED_MARKER).exists() {
        match merge_into_parent(entry, target_dir) {
            Ok(true) => out.replaced_parent += 1,
            Ok(false) => out.kept_parent += 1,
            Err(error) => {
                tracing::warn!(target: "edit_cache", %error, path_len = entry.path.len(), "scope handover: merge failed, skipped");
                out.skipped += 1;
            }
        }
        return;
    }
    match move_entry(entry, target_dir) {
        Ok(()) => out.moved += 1,
        Err(error) => {
            // 标记没搬过去就不算记录；别留下旁注和过程累计，免得父对话之后的写入累加到旧数上。
            if !target_dir.join(BASELINE_FILE).exists() && !target_dir.join(CREATED_MARKER).exists()
            {
                let _ = std::fs::remove_file(target_dir.join(ORIGIN_FILE));
                let _ = std::fs::remove_file(target_dir.join(CHURN_FILE));
                let _ = std::fs::remove_file(target_dir.join(ORDER_FILE));
            }
            tracing::warn!(target: "edit_cache", %error, path_len = entry.path.len(), "scope handover: move failed, skipped");
            out.skipped += 1;
        }
    }
}

/// 作用域 `scope_id` 结束（release / settle / 启动回收）时调用：工作树外的待审改动迁到 `parent_thread_id`，
/// 其余丢弃，最后清掉作用域的整个缓存目录。父对话不在本账号 `user.db` 里（已删除 / 别的账号）
/// 时不迁移，只清理。
pub fn hand_over_scope(
    user_root: &Path,
    scope_id: &str,
    parent_thread_id: &str,
    worktree_dir: &Path,
) -> ScopeHandover {
    let mut out = ScopeHandover::default();
    if !is_single_segment(scope_id) {
        return out;
    }
    let Ok(dirs) = std::fs::read_dir(thread_dir(user_root, scope_id)) else {
        return out;
    };
    let dirs: Vec<_> = dirs.flatten().map(|d| d.path()).collect();
    let migrate = is_single_segment(parent_thread_id)
        && parent_thread_id != scope_id
        && parent_known(user_root, parent_thread_id);
    let parent_dir = thread_dir(user_root, parent_thread_id);
    for dir in dirs.into_iter().filter(|d| d.is_dir()) {
        let marked = dir.join(BASELINE_FILE).exists() || dir.join(CREATED_MARKER).exists();
        let Some(entry) = entry_at(dir) else {
            if marked {
                tracing::warn!(target: "edit_cache", "scope handover: origin unreadable, skipped");
                out.skipped += 1;
            }
            continue;
        };
        if migrate {
            hand_over_entry(&entry, &parent_dir, worktree_dir, &mut out);
        }
    }
    if let Err(error) = purge_thread(user_root, scope_id) {
        tracing::warn!(target: "edit_cache", %error, "scope handover: scope cache not purged");
    }
    out
}

#[cfg(test)]
#[path = "handover_tests.rs"]
mod tests;
