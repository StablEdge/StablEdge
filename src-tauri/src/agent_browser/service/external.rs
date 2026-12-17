//! 外部任务会话不共享登录态（Q315 / Q396）。
//!
//! 会话来源复用 Q315「外部任务会话一律不注入密钥」的同一判定
//! [`crate::issues::exec_cap::external_session`]（内部是
//! [`crate::issues::exec_cap::external_session_blocking`]，cicd 路由复用同一个）：推导出任何封顶都算外部，包括本人已放开的
//! `local_edit`、查不清的 `no_exec`，判定任务中断也按外部（fail closed）。外部会话：
//!
//! - 有系统 Edge：用独立的空白 profile（[`profile::external_profile_dir`]，启动前清空、进程关停时删掉），
//!   不读、不注入、不回写内置浏览器的 Cookie，`sync_cookies_back` 返回 0，询问档不弹卡；
//!   每次跳过都给模型一条 [`notes::CODE_SKIPPED_EXTERNAL_TASK`] 提示；
//! - 没有系统 Edge（回落内嵌 WebView2，与用户共用默认身份）：`browser_open` 直接拒绝
//!   （[`notes::CODE_EXTERNAL_NO_ISOLATED_BROWSER`]）；
//! - 动作前来源变成了外部、而本 thread 的浏览器不是按外部隔离开的：关掉它，要求重新打开
//!   （[`notes::CODE_EXTERNAL_SESSION_RESET`]）。
//!
//! 没有绑定用户目录（只在单测里出现）时没有任务库可查，按本人处理，与 exec_cap 推导
//! 「没有任务库 → Free」同口径。现在没有任何开关可以放开这条限制。

use super::cookie_io::{self, AgentLogin};
use super::{backend_of, sharing, SharedState};
use crate::agent_browser::cookies::notes;
use crate::agent_browser::settings::SiteLoginChoice;
use crate::agent_browser::{profile, AgentBrowserError};
use crate::issues::exec_cap::external_session;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

/// 按外部任务会话隔离过的 `(user_root, thread)`：判定与动作之间来源变了也照样拦（只会更严）。
static ISOLATED: LazyLock<Mutex<HashSet<(PathBuf, String)>>> = LazyLock::new(Mutex::default);

fn isolated_key(root: &Path, thread_id: &str) -> (PathBuf, String) {
    (root.to_path_buf(), thread_id.to_string())
}

fn was_isolated(root: &Path, thread_id: &str) -> bool {
    ISOLATED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(&isolated_key(root, thread_id))
}

fn mark_isolated(root: &Path, thread_id: &str, external: bool) {
    let mut set = ISOLATED.lock().unwrap_or_else(PoisonError::into_inner);
    if external {
        set.insert(isolated_key(root, thread_id));
    } else {
        set.remove(&isolated_key(root, thread_id));
    }
}

async fn root_of(state: &SharedState) -> Option<PathBuf> {
    state.read().await.user_root().map(Path::to_path_buf)
}

/// 登录态要不要整体跳过：此刻推导是外部任务会话，或本 thread 已按外部隔离过。
async fn login_blocked(state: &SharedState, thread_id: &str) -> bool {
    let Some(root) = root_of(state).await else {
        return false;
    };
    was_isolated(&root, thread_id) || external_session(root, Some(thread_id)).await
}

fn skipped_note() -> String {
    notes::tagged(
        notes::CODE_SKIPPED_EXTERNAL_TASK,
        notes::NOTE_SKIPPED_EXTERNAL_TASK,
    )
}

/// `open` 前按会话来源选 profile：外部 → 有 Edge 用空白独立 profile、没有 Edge 拒绝；本人 → 共享规则。
/// 来源变化让后端关掉了原进程时，清掉本 thread 的标签簿记，本次 `open` 新开标签。
pub(super) async fn isolate(state: &SharedState, thread_id: &str) -> Result<(), AgentBrowserError> {
    let Some(root) = root_of(state).await else {
        return Ok(());
    };
    let external = external_session(root.clone(), Some(thread_id)).await;
    let backend = backend_of(state).await;
    if external && !backend.supports_isolated_profile() {
        mark_isolated(&root, thread_id, true);
        tracing::info!(target: "stabledge::agent_browser", thread = thread_id, code = notes::CODE_EXTERNAL_NO_ISOLATED_BROWSER, "external task session refused: no isolated agent browser");
        return Err(AgentBrowserError::Unsupported(notes::tagged(
            notes::CODE_EXTERNAL_NO_ISOLATED_BROWSER,
            notes::NOTE_EXTERNAL_NO_ISOLATED_BROWSER,
        )));
    }
    if backend.supports_isolated_profile() {
        let dir = external.then(|| profile::external_profile_dir(&root, thread_id));
        if backend.set_profile_override(thread_id, dir).await {
            state.write().await.remove_session(thread_id);
        }
    }
    mark_isolated(&root, thread_id, external);
    Ok(())
}

/// 动作前：此刻是外部任务会话、而本 thread 现有的浏览器不是按外部隔离开的（沿用共享 profile
/// 或内嵌标签），关掉它并要求重新 `browser_open`。没有会话时交给调用方照常报无目标。
pub(super) async fn ensure_isolated(
    state: &SharedState,
    thread_id: &str,
) -> Result<(), AgentBrowserError> {
    let Some(root) = root_of(state).await else {
        return Ok(());
    };
    let backend = backend_of(state).await;
    if was_isolated(&root, thread_id) && backend.supports_isolated_profile() {
        return Ok(());
    }
    let has_session = state.read().await.session_for_thread(thread_id).is_some();
    if !has_session || !external_session(root, Some(thread_id)).await {
        return Ok(());
    }
    state.write().await.remove_session(thread_id);
    if let Err(e) = backend.close_all(thread_id).await {
        tracing::warn!(target: "stabledge::agent_browser", thread = thread_id, error = %e, "close shared agent browser of external task session failed");
    }
    Err(AgentBrowserError::Unsupported(notes::tagged(
        notes::CODE_EXTERNAL_SESSION_RESET,
        notes::NOTE_EXTERNAL_SESSION_RESET,
    )))
}

/// 打开前注入登录态；外部任务会话跳过（不读内嵌浏览器）并给提示。
/// 共享规则整体跳过（`off`、询问档下该站选过「不使用」）时也补一行 0 条说明（[`cookie_io::skipped_note`]）。
pub(super) async fn sync_cookies_to_agent(
    state: &SharedState,
    thread_id: &str,
    url: &str,
) -> AgentLogin {
    if login_blocked(state, thread_id).await {
        tracing::info!(target: "stabledge::agent_browser", thread = thread_id, code = notes::CODE_SKIPPED_EXTERNAL_TASK, "login sharing skipped for external task session");
        return AgentLogin {
            note: Some(skipped_note()),
            ..AgentLogin::default()
        };
    }
    let mut login = sharing::sync_cookies_to_agent(state, thread_id, url).await;
    if login.note.is_none() && login.prompt.is_none() && login.applied == 0 {
        login.note = cookie_io::skipped_note(state, url).await;
    }
    login
}

type WriteBackLock = Arc<tokio::sync::Mutex<()>>;

/// 每个 thread 一把 Cookie 回写锁：轮末与 close / close_tab / login / 切换登录方式的回写
/// 串行执行，不会两条同时导出、同时写内置浏览器。空闲的锁（只剩表里这一份引用）顺手摘掉。
static WRITE_BACK_LOCKS: LazyLock<Mutex<HashMap<String, WriteBackLock>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn write_back_lock(thread_id: &str) -> WriteBackLock {
    let mut locks = WRITE_BACK_LOCKS
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    locks.entry(thread_id.to_string()).or_default().clone()
}

/// 持 thread 锁回写。先清标记再导出：导出期间的新动作会重新标脏，留给下一次回写。
/// `only_if_dirty` 时上次回写后没再用过（或会话已关）就不导出。
async fn write_back_serialized(state: &SharedState, thread_id: &str, only_if_dirty: bool) -> usize {
    let lock = write_back_lock(thread_id);
    let _held = lock.lock().await;
    let dirty = state.write().await.take_cookies_dirty(thread_id);
    if only_if_dirty && !dirty {
        return 0;
    }
    if login_blocked(state, thread_id).await {
        return 0;
    }
    sharing::write_back_cookies(state, thread_id).await
}

/// 把 agent 浏览器的 Cookie 写回内置浏览器（规则见 [`sharing::write_back_cookies`]）；
/// 外部任务会话不写回，返回 0。close / close_tab / login / 切换登录方式走这里，总是导出。
pub async fn sync_cookies_back(state: &SharedState, thread_id: &str) -> usize {
    write_back_serialized(state, thread_id, false).await
}

/// 轮末回写：只在这一轮用过 agent 浏览器、会话仍在时导出（本轮已经 close / login 回写过的
/// 不再写）。不会拉起浏览器，失败只记 warn。
pub async fn sync_cookies_back_at_turn_end(state: &SharedState, thread_id: &str) -> usize {
    write_back_serialized(state, thread_id, true).await
}

/// 轮次收尾（`TurnEndNotice::fire`）异步调 [`sync_cookies_back_at_turn_end`]，不阻塞本轮结束。
/// 日志只记条数，不记 Cookie 内容。
pub fn spawn_turn_end_write_back(state: SharedState, thread_id: String) {
    crate::runtime::spawn_background(async move {
        let count = sync_cookies_back_at_turn_end(&state, &thread_id).await;
        if count > 0 {
            tracing::debug!(target: "stabledge::agent_browser", thread = %thread_id, count, "cookies written back at turn end");
        }
    });
}

/// 询问卡作答（规则见 [`sharing::apply_login_choice_shared`]）；外部任务会话不记、不读，只回提示。
pub async fn apply_login_choice(
    state: &SharedState,
    thread_id: &str,
    choice: SiteLoginChoice,
) -> Result<String, AgentBrowserError> {
    if login_blocked(state, thread_id).await {
        return Ok(skipped_note());
    }
    sharing::apply_login_choice_shared(state, thread_id, choice).await
}

/// 跨域集成测试（`issues/tests/exec_cap_browser_tests.rs`）用：预置「内嵌浏览器读到的 Cookie」、
/// 查某个用户目录下读过几次内嵌浏览器。
#[cfg(test)]
pub(crate) mod test_hooks {
    use super::super::cookie_io::{TEST_EMBEDDED, TEST_EMBEDDED_READS};
    use crate::agent_browser::cookies::CookieRecord;
    use std::path::Path;

    pub(crate) fn preset_embedded(thread_id: &str, records: Vec<CookieRecord>) {
        TEST_EMBEDDED
            .lock()
            .unwrap()
            .insert(thread_id.to_string(), records);
    }

    pub(crate) fn embedded_reads(root: &Path) -> usize {
        TEST_EMBEDDED_READS
            .lock()
            .unwrap()
            .get(root)
            .copied()
            .unwrap_or(0)
    }
}
