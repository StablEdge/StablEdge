//! 会话级工作树：会话 Fork 出的对话在独立工作树里继续。
//!
//! 按真实 thread id 登记（子代理的按虚拟作用域 id，见上层模块）。对话的作用域不变，只有执行
//! 落进工作树。记录文件与子代理共用 `<user_root>/worktrees/<id>.json`，多记 `session_thread_id`；
//! 启动和切换账号时 [`hydrate_sessions`] 读回。
//!
//! 「执行落在哪里」随 `/secure/config/scope` 的 `worktree` 字段告诉模型（写进 head 的 `scope`），
//! 发没发过由对话历史里的 definitionState 推出，这里不记账。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use super::{
    build, finish_message, overlay_id, read_records, settle, strip_root, worktrees_root,
    write_meta, WorktreeError, WorktreeFinished, WorktreeOverlay, ERROR_NOT_FOUND,
};

/// 旧版记「还欠模型一条离开说明」的目录（`exits/<thread>.json`）。现在由历史里的旧工作树
/// 标记触发 scope 重发，这些记录已无用，启动时删除。
const LEGACY_EXITS_DIR: &str = "exits";

type Sessions = Mutex<HashMap<String, Arc<WorktreeOverlay>>>;

/// 会话级工作树：真实 thread id → 工作树。
pub(super) fn sessions() -> &'static Sessions {
    static SESSIONS: OnceLock<Sessions> = OnceLock::new();
    SESSIONS.get_or_init(Default::default)
}

/// 对话所在的会话级工作树。
pub fn session(thread_id: &str) -> Option<Arc<WorktreeOverlay>> {
    sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .get(thread_id)
        .cloned()
}

#[cfg(test)]
pub(crate) fn set_session_for_test(thread_id: &str, overlay: Option<WorktreeOverlay>) {
    let mut sessions = sessions().lock().expect("worktree sessions poisoned");
    match overlay {
        Some(overlay) => sessions.insert(thread_id.to_string(), Arc::new(overlay)),
        None => sessions.remove(thread_id),
    };
}

/// 这个账号下所有会话级工作树。
pub fn session_list(user_root: &Path) -> Vec<(String, Arc<WorktreeOverlay>)> {
    let root = worktrees_root(user_root);
    let mut list: Vec<_> = sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .iter()
        .filter(|(_, overlay)| overlay.worktree_dir.starts_with(&root))
        .map(|(thread_id, overlay)| (thread_id.clone(), Arc::clone(overlay)))
        .collect();
    list.sort_by(|a, b| a.0.cmp(&b.0));
    list
}

/// 原项目落在 `roots` 之内的会话级工作树目录：窗口打开的项目被 Fork 进工作树后，
/// 文件树与 Git 面板跟到这些目录时也要放行。
///
/// 也包括分支工作树（没有绑定对话时状态栏同样要能操作它）；重复目录去掉。
pub fn session_roots_within(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .values()
        .filter(|overlay| {
            roots
                .iter()
                .any(|root| strip_root(&overlay.origin_root, root).is_some())
        })
        .map(|overlay| overlay.project_root.clone())
        .collect();
    for dir in super::user_branch::roots_within(roots) {
        if !found.contains(&dir) {
            found.push(dir);
        }
    }
    found
}

/// 会话 Fork 出的对话 `thread_id` 放进一份新工作树。
///
/// 父对话本身在工作树里时（`from`），从父工作树当前的提交切出，新对话看到的文件与它继承的
/// 历史一致；父工作树有未提交的改动时拒绝（不替用户提交）。否则从原项目的 HEAD 切出。
pub async fn create_session(
    user_root: &Path,
    thread_id: &str,
    origin_root: &Path,
    from: Option<&WorktreeOverlay>,
) -> Result<(Arc<WorktreeOverlay>, bool), WorktreeError> {
    if session(thread_id).is_some() {
        return Err(WorktreeError::unavailable("这条对话已经在工作树里"));
    }
    let (_, overlay, dirty) = build(
        user_root,
        thread_id,
        origin_root,
        Some(thread_id.to_string()),
        from,
    )
    .await?;
    let overlay = Arc::new(overlay);
    sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .insert(thread_id.to_string(), Arc::clone(&overlay));
    Ok((overlay, dirty))
}

fn take_session(thread_id: &str) -> Result<Arc<WorktreeOverlay>, WorktreeError> {
    sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .remove(thread_id)
        .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "这条对话不在工作树里"))
}

/// 用户结束对话的工作树：提交改动到分支、移除目录；没有改动时连分支一起删。
///
/// 先注销再动磁盘（之后的路径请求不再落进工作树）；提交失败时重新登记，对话照旧在工作树里，
/// 用户可以重试。
pub async fn finish_session(
    user_root: &Path,
    thread_id: &str,
    message: &str,
) -> Result<WorktreeFinished, WorktreeError> {
    if super::user_branch::is_user_branch_thread(thread_id) {
        return Err(WorktreeError::unavailable(
            "这条对话绑定的是分支工作树：在分支面板中解绑或关闭工作树（不会自动提交到你的分支）",
        ));
    }
    let overlay = take_session(thread_id)?;
    let id = overlay_id(&overlay);
    match settle(user_root, &id, &overlay, &finish_message(message)).await {
        Ok(finished) => {
            crate::edit_cache::keep_changes(user_root, thread_id, None);
            Ok(finished)
        }
        Err(error) => {
            sessions()
                .lock()
                .expect("worktree sessions poisoned")
                .insert(thread_id.to_string(), overlay);
            Err(error)
        }
    }
}

/// 对话不在了（删除、或分叉写库失败）：同样提交并移除。失败时把记录降成普通遗留，
/// 下次启动由 [`super::recover_leftovers`] 回收，不会因为「对话还在」被一直跳过。
pub async fn discard_session(
    user_root: &Path,
    thread_id: &str,
    message: &str,
) -> Result<Option<WorktreeFinished>, WorktreeError> {
    // 分支工作树只解绑：目录和用户分支都留着，绝不替用户提交。
    if super::user_branch::unbind_thread(user_root, thread_id)? {
        return Ok(None);
    }
    let Ok(overlay) = take_session(thread_id) else {
        return Ok(None);
    };
    let id = overlay_id(&overlay);
    match settle(user_root, &id, &overlay, &finish_message(message)).await {
        Ok(finished) => {
            crate::edit_cache::keep_changes(user_root, thread_id, None);
            Ok(Some(finished))
        }
        Err(error) => {
            let orphan = WorktreeOverlay {
                session_thread_id: None,
                ..(*overlay).clone()
            };
            let _ = write_meta(user_root, &id, &orphan);
            Err(error)
        }
    }
}

/// 删除旧版的离开说明记录。它们只是「下一条消息带一句说明」的提示：对应对话的历史里留着
/// 旧版工作树标记，sidecar 据此重发 scope，删掉不会丢信息。
pub(super) fn remove_legacy_exit_notes(user_root: &Path) {
    let dir = worktrees_root(user_root).join(LEGACY_EXITS_DIR);
    if !dir.exists() {
        return;
    }
    if let Err(error) = std::fs::remove_dir_all(&dir) {
        tracing::warn!(%error, "remove legacy worktree exit notes failed");
    }
}

pub(super) fn is_live_session(overlay: &WorktreeOverlay) -> bool {
    overlay.session_thread_id.is_some() && overlay.worktree_dir.is_dir()
}

/// 启动和切换账号时同步重新登记对话的工作树（只读记录文件，不跑 git），先于任何对话发请求。
/// 旧版离开说明记录在这里删：切换账号只走登记、不走启动回收，放在回收里会漏掉别的账号。
pub fn hydrate_sessions(user_root: &Path) {
    remove_legacy_exit_notes(user_root);
    {
        // setup 主线程上跑：锁中毒时沿用里面的数据，不连锁 panic。
        let mut sessions = sessions()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (_, overlay) in read_records(user_root) {
            if !is_live_session(&overlay) {
                continue;
            }
            if let Some(thread_id) = overlay.session_thread_id.clone() {
                sessions.insert(thread_id, Arc::new(overlay));
            }
        }
    }
    super::user_branch::hydrate(user_root);
}
