//! 执行层推送阻断（Q136-C9 P0）。
//!
//! [`super::classify`] 只看命令原文，`bash -c`、git alias、脚本、`python` 里的 `subprocess` 之类
//! 的间接调用认不出来。这里换一个层面兜底：会话受任务约束、且授权不到推送档（`push_pr`）时，
//! 宿主给 oneshot 子进程注入一组环境变量，所有子孙进程都会继承：
//! - `GIT_CONFIG_COUNT` 下追加 `url.<哨兵>://.pushInsteadOf`，把推送 URL 改写成不存在的协议，
//!   fetch 不受影响；显式 `pushurl` 与本地更具体的改写规则由 [`probe`] 按当前目录配置补项；
//! - `GIT_SSH_COMMAND` 指向一段 shim：推送（`receive-pack`）拒绝，fetch（`upload-pack`）放行；
//! - `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`；`GH_TOKEN` / `GITLAB_TOKEN` 设成占位值。
//!
//! 执行结束后由路由用 [`detect_blocked`] 在输出里找哨兵，命中就补一次 `gate::guard(PushPr)`，
//! 和直接 `git push` 被拦时一样转「等我审」。
//!
//! 威胁模型：防模型失误和常见间接手法，不防有意对抗的任意代码执行（刻意清掉环境变量、
//! 直接读凭据再走 HTTP API 等拦不住，见 `docs/error-codes.md` §9.8.1）。

pub mod constants;
pub mod probe;

use self::constants as c;
use super::binding::{bind, store_unreadable_why, thread_of, Binding};
use super::codes::{ISSUE_GATE_STORE_UNREADABLE, ISSUE_MANDATE_DENIED};
use super::mandate::{self, Policy};
use super::owner::{HostParents, ParentLookup};
use super::revalidate::revalidate;
use super::tier::Tier;
use crate::terminal::TerminalOwner;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// 要阻断推送的原因。只读探测得出，不写审计、不转「等我审」。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushDenyProfile {
    /// `ISSUE_MANDATE_DENIED`（授权不足），或归属链 / 任务库查不清时对应的 `ISSUE_GATE_*`。
    pub code: &'static str,
    pub why: String,
}

impl PushDenyProfile {
    /// 要注入子进程的环境变量。`existing_count` 是子进程会继承的 `GIT_CONFIG_COUNT`，
    /// `probed` 是 [`probe::probe`] 按当前目录配置补的改写项。longpaths 一并写入，序号顺延。
    pub fn env(
        &self,
        existing_count: Option<&OsStr>,
        probed: &[(String, String)],
    ) -> Vec<(String, String)> {
        let mut entries: Vec<(String, String)> = c::NETWORK_URL_PREFIXES
            .iter()
            .map(|prefix| (c::PUSH_INSTEAD_OF_KEY.to_owned(), (*prefix).to_owned()))
            .collect();
        entries.extend(probed.iter().take(c::PROBED_ENTRIES_MAX).cloned());
        let mut env = crate::terminal::git_env::agent_git_env_with(
            TerminalOwner::Agent,
            existing_count,
            &entries,
        );
        env.extend(plain_env());
        env
    }

    /// 同 [`Self::env`]，`GIT_CONFIG_COUNT` 取自当前进程环境（子进程会继承它）。
    pub fn env_from_process(&self, probed: &[(String, String)]) -> Vec<(String, String)> {
        let existing = std::env::var_os(crate::git_worktree::long_paths::ENV_GIT_CONFIG_COUNT);
        self.env(existing.as_deref(), probed)
    }
}

fn plain_env() -> Vec<(String, String)> {
    let mut env = vec![
        (c::ENV_GIT_SSH_COMMAND.to_owned(), c::SSH_SHIM.to_owned()),
        (
            c::ENV_GIT_SSH_VARIANT.to_owned(),
            c::GIT_SSH_VARIANT_SSH.to_owned(),
        ),
        (
            c::ENV_GIT_TERMINAL_PROMPT.to_owned(),
            c::GIT_TERMINAL_PROMPT_OFF.to_owned(),
        ),
        (
            c::ENV_GCM_INTERACTIVE.to_owned(),
            c::GCM_INTERACTIVE_NEVER.to_owned(),
        ),
    ];
    env.extend(
        c::FORGE_TOKEN_ENVS
            .iter()
            .map(|name| ((*name).to_owned(), c::FORGE_TOKEN_SENTINEL.to_owned())),
    );
    env
}

/// 会话的推送阻断档位：不受约束（没有任务库、链上没有 open 任务），或链上每条 open 任务的授权
/// 都够推送档时返回 `None`；授权不足，或归属链 / 任务库查不清（fail-closed）时返回 `Some`。
/// 与 [`super::gate::check_with`] 同口径，但只读：不写审计、不吊销授权、不转「等我审」。
pub fn profile_for(
    user_root: &Path,
    thread: &str,
    parents: &dyn ParentLookup,
) -> Option<PushDenyProfile> {
    let (chain, conn) = match bind(user_root, thread, parents) {
        Binding::Unbound => return None,
        Binding::Unclear { code, why } => return Some(PushDenyProfile { code, why }),
        Binding::Chain { chain, conn } => (chain, conn),
    };
    let rows = match super::rows::open_for_threads(&conn, &chain, super::store::now_ms()) {
        Ok(rows) => rows,
        Err(e) => return Some(unreadable(&e)),
    };
    let policy = Policy::current();
    for row in rows {
        let id = row.record.id;
        let current = match mandate::latest(&conn, &id) {
            Ok(current) => current,
            Err(e) => return Some(unreadable(&e)),
        };
        if let Err(reason) = revalidate(current.as_ref(), Tier::PushPr, &policy) {
            return Some(PushDenyProfile {
                code: ISSUE_MANDATE_DENIED,
                why: format!(
                    "任务 {id} 的授权不到 {}（{}）",
                    Tier::PushPr.as_str(),
                    reason.as_str()
                ),
            });
        }
    }
    None
}

fn unreadable(error: &dyn std::fmt::Display) -> PushDenyProfile {
    PushDenyProfile {
        code: ISSUE_GATE_STORE_UNREADABLE,
        why: store_unreadable_why(error),
    }
}

/// 生产入口：父对话查找用 `user.db`（打不开时按查找失败处理）。
pub fn profile_for_blocking(user_root: &Path, thread: &str) -> Option<PushDenyProfile> {
    if super::binding::no_issue_store(user_root) {
        return None;
    }
    // 连接从池里借（Q-286），父对话查找只读。
    crate::storage::db::user_db_pool::with_optional_user_db(user_root, |user_db| {
        profile_for(user_root, thread, &HostParents { user_db })
    })
}

/// Gateway 路由用的异步入口。没带 thread 的调用不归任何任务，返回 `None`。
pub async fn profile(user_root: PathBuf, thread: Option<String>) -> Option<PushDenyProfile> {
    let thread = thread_of(thread)?;
    tokio::task::spawn_blocking(move || profile_for_blocking(&user_root, &thread))
        .await
        .unwrap_or_else(|e| Some(unreadable(&e)))
}

/// 输出里有没有执行层拦下推送的标记（哨兵协议名或 shim 的拒绝行）。只认自定义标记，
/// 不依赖 git 的报错文案；单纯展示改写后的 URL（`<哨兵>://…`）不算。
pub fn detect_blocked(stdout: &str, stderr: &str) -> bool {
    [stdout, stderr].iter().any(|text| hit(text))
}

fn hit(text: &str) -> bool {
    if c::BLOCKED_MARKERS
        .iter()
        .any(|marker| text.contains(marker))
    {
        return true;
    }
    text.match_indices(c::PUSH_BLOCK_SCHEME).any(|(at, found)| {
        text[at + found.len()..]
            .chars()
            .next()
            .is_some_and(|next| c::CLOSING_QUOTES.contains(&next))
    })
}

/// `GH_TOKEN` / `GITLAB_TOKEN` 注入前的检查：推送被阻断的会话不注入真实令牌。
/// 只拒绝、不转「等我审」：直接 `gh pr create` 会被命令分档拦下并转审，批准后这里自然放行。
pub async fn deny_forge_tokens(user_root: PathBuf, thread: Option<&str>) -> Result<(), String> {
    match profile(user_root, thread.map(str::to_owned)).await {
        None => Ok(()),
        Some(found) => {
            tracing::warn!(code = found.code, why = %found.why, "forge token injection denied");
            Err(format!(
                "{ISSUE_MANDATE_DENIED}: {}，受任务约束的会话不注入代码托管令牌（{}）；需要推送或开 PR 时直接执行对应命令，会转给本人审批",
                found.why,
                c::FORGE_TOKEN_ENVS.join(" / ")
            ))
        }
    }
}
