//! shell 命令守门里的一次性放行传递（Q196）。
//!
//! [`guard_command_with`] 保留原先 `gate::guard_shell` 的「命令分档 → 提交守门」顺序和判断方式：没有外部
//! 交接任务的放行时 `held` 一直为空，每一步都和改动前一样（本人任务的放行恒为空，见
//! [`super::one_shot::admits`]）。多出来的两点：
//!
//! 1. 命令分档里 gate 认出的放行交给随后的提交守门复用，`git commit && git push` 只消费一次，
//!    不会在提交检查里再被拦；
//! 2. 命令分档认不出推送（git alias 等，只有执行层能拦）、但归属链上有一条按「执行层拦下这条命令」
//!    批准的放行时（[`super::one_shot::pending`]，只读），先按推送档走一次 gate 认出并消费。否则执行层
//!    注入阻断后推送照样被挡，放行却要等执行后的补检才被白白用掉。
//!
//! 返回的 [`ExecPass`] 由路由沿同一次调用交给执行层，执行层只认它，不回库里复查。

use super::binding::{bind, thread_of, Binding};
use super::classify::classify_shell;
use super::gate::{guard_with_passes, HostParents, ParentLookup};
use super::mandate::Policy;
use super::one_shot::{self, clip_detail, ExecPass, Pass};
use super::push_guard::constants::AUDIT_DETAIL_PREFIX;
use super::tier::Tier;
use std::path::{Path, PathBuf};

/// 执行层拦下推送时 gate 记的 detail（路由侧 `check_output` 也用它），重试时按它认放行。
/// 命令超长时带截断标记（[`clip_detail`]）。
pub fn exec_detail(command: &str) -> String {
    clip_detail(&format!("{AUDIT_DETAIL_PREFIX}{command}"))
}

/// 归属链上有没有按这条命令批准、还没用掉的推送档放行。只读；查不清时按没有处理（照常由执行层拦）。
fn exec_pending(user_root: &Path, thread: &str, command: &str, parents: &dyn ParentLookup) -> bool {
    let Binding::Chain { chain, conn } = bind(user_root, thread, parents) else {
        return false;
    };
    let fp = one_shot::fingerprint(command);
    let now = super::store::now_ms();
    one_shot::pending(&conn, &chain, Tier::PushPr, &fp, now).unwrap_or_else(|error| {
        tracing::warn!(thread, %error, "读不出一次性放行，按没有放行处理");
        false
    })
}

/// 可测入口：父对话查找与策略由调用方给。
pub fn guard_command_with(
    user_root: &Path,
    thread: &str,
    command: &str,
    policy: &Policy,
    parents: &dyn ParentLookup,
) -> Result<ExecPass, String> {
    let classified = classify_shell(command);
    let mut held: Vec<Pass> = Vec::new();
    if let Some(tier) = classified {
        let detail = clip_detail(command);
        held = guard_with_passes(user_root, thread, tier, &detail, policy, parents, &held)?;
    }
    let below_push = classified.is_none_or(|tier| tier < Tier::PushPr);
    if below_push && exec_pending(user_root, thread, command, parents) {
        let detail = exec_detail(command);
        let tier = Tier::PushPr;
        held = guard_with_passes(user_root, thread, tier, &detail, policy, parents, &held)?;
    }
    let held = super::commit_gate::guard_commit_passes(
        user_root, thread, command, policy, parents, &held,
    )?;
    Ok(ExecPass::new(command, held))
}

/// [`super::gate::guard_shell_passes`] 调的异步入口。没带 thread、本机没有任务库时直接放行，不碰任何库。
pub async fn guard_command(
    user_root: PathBuf,
    thread: Option<String>,
    command: &str,
) -> Result<ExecPass, String> {
    let Some(thread) = thread_of(thread) else {
        return Ok(ExecPass::default());
    };
    if super::binding::no_issue_store(&user_root) {
        return Ok(ExecPass::default());
    }
    let command = command.to_owned();
    tokio::task::spawn_blocking(move || {
        // 每条终端命令都要判：连接从池里借（Q-286），父对话查找只读。
        crate::storage::db::user_db_pool::with_optional_user_db(&user_root, |user_db| {
            let parents = HostParents { user_db };
            guard_command_with(&user_root, &thread, &command, &Policy::current(), &parents)
        })
    })
    .await
    .map_err(|e| format!("{}: {e}", super::codes::ISSUE_MANDATE_DENIED))?
}
