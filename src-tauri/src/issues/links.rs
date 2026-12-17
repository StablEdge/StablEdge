//! 任务关联：系统提醒防重复转换，以及合并 / 提交回报时自动写入分支、提交关联。
//!
//! 自动关联找任务有两条路，结果取并集：
//! 1. 分支名里带任务 id（`issue-<id 前 N 位>-…`，见 [`ISSUE_BRANCH_PREFIX`]），前缀唯一命中才算；
//! 2. 发起动作的会话沿归属链（宽松版）上的未结束任务。
//!
//! 关联行 `INSERT OR IGNORE`，只有真正新增的那条才写一条 `linked` 历史（历史表只追加）。
//! 这是尽力而为：写失败只记日志，不影响合并 / 提交本身。

use super::codes::{IssueError, IssueResult, ISSUE_ALREADY_CONVERTED, ISSUE_INVALID_INPUT};
use super::constants::{
    history_kind as hk, HISTORY_ACTOR_HOST, ISSUES_DB_FILE, ISSUE_BRANCH_ID_CHARS,
    ISSUE_BRANCH_PREFIX, ISSUE_REMINDER_LINK_PREFIX,
};
use super::model::{IssueLink, LinkKind};
use super::owner::{owner_chain, HostParents};
use super::rows::{self, add_history};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

/// 同一条系统提醒只能转一次任务：已有带同一提醒关联的任务时报错，`key` 给出那个任务的 id。
/// 提醒关联的值必须带 [`ISSUE_REMINDER_LINK_PREFIX`]。
pub fn ensure_not_converted(conn: &Connection, links: &[IssueLink]) -> IssueResult<()> {
    for link in links.iter().filter(|l| l.kind == LinkKind::Reminder) {
        if !link.value.trim().starts_with(ISSUE_REMINDER_LINK_PREFIX) {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                format!("提醒关联要以 {ISSUE_REMINDER_LINK_PREFIX} 开头"),
            ));
        }
        let existing: Option<String> = conn
            .query_row(
                "SELECT issue_id FROM issue_link WHERE kind = ?1 AND value = ?2 LIMIT 1",
                params![LinkKind::Reminder.as_str(), link.value.trim()],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return Err(IssueError::new(
                ISSUE_ALREADY_CONVERTED,
                format!("这条提醒已经转成任务 {id}"),
            )
            .with_key(id));
        }
    }
    Ok(())
}

/// 分支名（短名或带 `stabledge/<短 id>/` 的全名）里带的任务 id 前缀。
pub fn issue_prefix_in_branch(branch: &str) -> Option<&str> {
    let leaf = branch.rsplit('/').next()?;
    let rest = leaf.strip_prefix(ISSUE_BRANCH_PREFIX)?;
    let prefix = rest.get(..ISSUE_BRANCH_ID_CHARS)?;
    prefix
        .chars()
        .all(|c| c.is_ascii_hexdigit())
        .then_some(prefix)
}

/// 任务 id 前缀唯一命中的任务；没有或不唯一返回 `None`。
fn issue_by_prefix(conn: &Connection, prefix: &str) -> IssueResult<Option<String>> {
    let mut stmt = conn.prepare("SELECT id FROM issue WHERE id LIKE ?1 || '%' LIMIT 2")?;
    let ids: Vec<String> = stmt
        .query_map([prefix.to_ascii_lowercase()], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok((ids.len() == 1).then(|| ids[0].clone()))
}

/// 一次合并 / 提交回报要写的关联。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Delivered {
    /// 交付所在的分支（任务分支或集成分支）。
    pub branches: Vec<String>,
    pub commit: Option<String>,
}

impl Delivered {
    fn links(&self) -> Vec<(LinkKind, String)> {
        let mut out: Vec<_> = self
            .branches
            .iter()
            .filter(|b| !b.trim().is_empty())
            .map(|b| (LinkKind::Branch, b.trim().to_owned()))
            .collect();
        if let Some(commit) = self
            .commit
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty())
        {
            out.push((LinkKind::Commit, commit.to_owned()));
        }
        out
    }
}

/// 找到要关联的任务并写关联与历史；返回有新增关联的任务 id。
pub fn record(
    conn: &mut Connection,
    chain: &[String],
    delivered: &Delivered,
    now: i64,
) -> IssueResult<Vec<String>> {
    let mut targets: Vec<String> = Vec::new();
    for branch in &delivered.branches {
        if let Some(prefix) = issue_prefix_in_branch(branch) {
            if let Some(id) = issue_by_prefix(conn, prefix)? {
                targets.push(id);
            }
        }
    }
    for row in rows::open_for_threads(conn, chain, now)? {
        targets.push(row.record.id);
    }
    targets.sort();
    targets.dedup();
    let links = delivered.links();
    let tx = conn.transaction()?;
    let mut touched = Vec::new();
    for id in &targets {
        let mut added = Vec::new();
        for (kind, value) in &links {
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
                params![id, kind.as_str(), value],
            )?;
            if inserted > 0 {
                added.push(format!("{}={value}", kind.as_str()));
            }
        }
        if !added.is_empty() {
            add_history(
                &tx,
                id,
                HISTORY_ACTOR_HOST,
                hk::LINKED,
                &added.join(" "),
                now,
            )?;
            tx.execute(
                "UPDATE issue SET updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            touched.push(id.clone());
        }
    }
    tx.commit()?;
    Ok(touched)
}

fn record_blocking(user_root: &Path, thread: &str, delivered: &Delivered) -> Result<(), String> {
    if !user_root.join(ISSUES_DB_FILE).exists() {
        return Ok(());
    }
    let user_db = crate::storage::db::open_user_db(user_root).ok();
    let chain = owner_chain(
        thread,
        &HostParents {
            user_db: user_db.as_ref(),
        },
    );
    let mut conn = super::service::open(user_root)?;
    let touched =
        record(&mut conn, &chain, delivered, super::store::now_ms()).map_err(|e| e.to_string())?;
    super::events::changed_many(&touched);
    Ok(())
}

/// Gateway 路由用：合并 / 提交成功后调用，失败只记日志。
pub async fn record_async(user_root: PathBuf, thread: String, delivered: Delivered) {
    let thread = thread.trim().to_owned();
    if thread.is_empty() || delivered.links().is_empty() {
        return;
    }
    let joined =
        tokio::task::spawn_blocking(move || record_blocking(&user_root, &thread, &delivered)).await;
    match joined {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::warn!(%error, "issues: 自动写关联失败"),
        Err(error) => tracing::warn!(%error, "issues: 自动写关联任务异常"),
    }
}
