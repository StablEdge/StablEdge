//! 接入时回拉 `thread_followup` 评论（Q315 后续）。
//!
//! 公开仓库外部人员在待接入 issue 下没 @ 我的评论，准入时只记了一条 `thread_followup` 事件
//! （detail = comment_id，不存正文，见 [`super::public_gate`]）。本人接入并交给 Agent 时，按 comment_id
//! 回拉正文，包进不可信边界（[`wrap_untrusted_clipped`]）后追加到 Agent 首条消息。
//!
//! - 条数上限 [`FOLLOWUP_MAX_COMMENTS`]（按记录先后取最早的几条）、正文总长上限
//!   [`FOLLOWUP_MAX_TOTAL_CHARS`]（超出的截断，边界仍闭合）；超出上限的条数在段尾注明。
//! - 拉取失败不挡接入：只记 warn（不记正文），并在段尾注明「有 N 条未能取回」。
//! - 归属核对：返回体的 `issue_url` 必须指向本 issue（`/repos/{repo}/issues/{n}`，n 取自
//!   `github:owner/repo#n`）；缺失或对不上按取回失败计，防止事件串号把别的 issue 的评论带进来。
//!   计划里缺仓库或 issue 号时整批按失败计（fail closed）。
//! - 联网在命令层、不持库：先 [`comment_ids`] 读出 id（短事务），再 [`fetch_all`] 拉取，最后把
//!   [`render`] 的结果交给 `external_accept::accept`。
//! - 宿主写的说明不含尖括号，不像边界标签。

use super::sources::constants::{GH_ISSUE_SEPARATOR, GH_THREAD_PREFIX};
use super::sources::github::GithubSource;
use super::sources::github_parse::comment_in_issue;
use super::store::{self, event_kind};
use super::types::IntakeSource;
use crate::issues::codes::IssueResult;
use crate::issues::untrusted::{escape_tags, wrap_untrusted_clipped};
use futures_util::future::BoxFuture;
use rusqlite::{params, Connection};

/// 一次接入最多回拉几条评论。
pub const FOLLOWUP_MAX_COMMENTS: usize = 10;
/// 回拉评论正文合计最多保留的字符数（逐条扣减，用完后其余不再附上）。
pub const FOLLOWUP_MAX_TOTAL_CHARS: usize = 6_000;
/// 作者名最多保留的字符数。
const FOLLOWUP_AUTHOR_MAX_CHARS: usize = 64;
const SECTION_HEAD: &str = "接入前这个 issue 下另有外部人员的后续评论（没有 @ 你，按时间先后）：";
const LABEL_AUTHOR: &str = "评论人：";

/// 拉到的一条评论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedComment {
    pub author: String,
    pub body: String,
}

/// 取回的一条评论连同它所属 issue 的 `issue_url`（由 [`fetch_all`] 核对归属）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedRaw {
    pub comment: FetchedComment,
    pub issue_url: String,
}

/// 按 comment_id 取评论正文（测试注入假实现）。
pub trait FollowupFetcher: Send + Sync {
    fn fetch<'a>(&'a self, comment_id: &'a str) -> BoxFuture<'a, Result<FetchedRaw, String>>;
}

/// 生产实现：GitHub 单条评论接口。
pub struct GithubFollowupFetcher {
    pub source: GithubSource,
    pub repo: String,
}

impl FollowupFetcher for GithubFollowupFetcher {
    fn fetch<'a>(&'a self, comment_id: &'a str) -> BoxFuture<'a, Result<FetchedRaw, String>> {
        Box::pin(async move {
            self.source
                .comment_body(&self.repo, comment_id)
                .await
                .map(|d| FetchedRaw {
                    comment: FetchedComment {
                        author: d.author,
                        body: d.body,
                    },
                    issue_url: d.issue_url,
                })
                .map_err(|e| e.message)
        })
    }
}

/// 回拉计划：要拉的 id（已按上限截好）和因条数上限没拉的条数。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FollowupPlan {
    pub repo: Option<String>,
    /// 期望的 issue 号（取自宿主保存的 external_thread_id），用来核对评论归属。
    pub issue: Option<u64>,
    pub ids: Vec<String>,
    pub over_limit: usize,
}

/// 拉取结果：成功的按顺序排好；失败的只计数。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FollowupFetched {
    pub comments: Vec<FetchedComment>,
    pub failed: usize,
    pub over_limit: usize,
}

/// GitHub 外部线程 id（`github:owner/repo#n`）里的仓库。
pub fn repo_of_thread(source: IntakeSource, external_thread_id: &str) -> Option<String> {
    if source != IntakeSource::Github {
        return None;
    }
    let rest = external_thread_id.trim().strip_prefix(GH_THREAD_PREFIX)?;
    let (repo, _) = rest.rsplit_once(GH_ISSUE_SEPARATOR)?;
    repo.contains('/').then(|| repo.to_owned())
}

/// GitHub 外部线程 id（`github:owner/repo#n`）里的 issue 号；n 必须是纯数字。
pub fn issue_of_thread(source: IntakeSource, external_thread_id: &str) -> Option<u64> {
    repo_of_thread(source, external_thread_id)?;
    let (_, number) = external_thread_id.trim().rsplit_once(GH_ISSUE_SEPARATOR)?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}

/// 读出这条待接入记下的 `thread_followup` comment_id（按记录先后），并按上限截好。
pub fn comment_ids(conn: &Connection, intake_id: &str) -> IssueResult<FollowupPlan> {
    let row = store::get(conn, intake_id)?;
    let mut stmt = conn.prepare(
        "SELECT detail FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2
         ORDER BY at, rowid",
    )?;
    let mut ids: Vec<String> = stmt
        .query_map(params![intake_id, event_kind::THREAD_FOLLOWUP], |r| {
            r.get(0)
        })?
        .collect::<rusqlite::Result<Vec<String>>>()?
        .into_iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect();
    ids.dedup();
    let over_limit = ids.len().saturating_sub(FOLLOWUP_MAX_COMMENTS);
    ids.truncate(FOLLOWUP_MAX_COMMENTS);
    Ok(FollowupPlan {
        repo: repo_of_thread(row.item.source, &row.item.external_thread_id),
        issue: issue_of_thread(row.item.source, &row.item.external_thread_id),
        ids,
        over_limit,
    })
}

/// 逐条拉取并核对归属；失败或不属于本 issue 的只计数并记 warn（不记正文）。
/// 计划里缺仓库或 issue 号时不发请求，整批按失败计。
pub async fn fetch_all(fetcher: &dyn FollowupFetcher, plan: &FollowupPlan) -> FollowupFetched {
    let (Some(repo), Some(issue)) = (plan.repo.as_deref(), plan.issue) else {
        return all_failed(plan, "expected repo or issue number unavailable");
    };
    let mut out = FollowupFetched {
        over_limit: plan.over_limit,
        ..FollowupFetched::default()
    };
    for id in &plan.ids {
        match fetcher.fetch(id).await {
            Ok(raw) if comment_in_issue(&raw.issue_url, repo, issue) => {
                out.comments.push(raw.comment)
            }
            Ok(_) => {
                tracing::warn!(target: "issues::intake", comment_id = %id, issue, "followup comment belongs to another issue");
                out.failed += 1;
            }
            Err(error) => {
                tracing::warn!(target: "issues::intake", comment_id = %id, %error, "followup comment fetch failed");
                out.failed += 1;
            }
        }
    }
    out
}

/// 没有可用的拉取客户端（凭据缺失、来源不是 GitHub 等）：全部按未能取回计。
pub fn all_failed(plan: &FollowupPlan, why: &str) -> FollowupFetched {
    if !plan.ids.is_empty() {
        tracing::warn!(target: "issues::intake", count = plan.ids.len(), why, "followup comments not fetched");
    }
    FollowupFetched {
        comments: Vec::new(),
        failed: plan.ids.len(),
        over_limit: plan.over_limit,
    }
}

/// 拼成追加到首条消息的一段；什么都没有时为 `None`。
pub fn render(fetched: &FollowupFetched) -> Option<String> {
    if fetched.comments.is_empty() && fetched.failed == 0 && fetched.over_limit == 0 {
        return None;
    }
    let mut out = vec![SECTION_HEAD.to_owned()];
    let mut budget = FOLLOWUP_MAX_TOTAL_CHARS;
    let mut dropped = 0usize;
    for comment in &fetched.comments {
        if budget == 0 {
            dropped += 1;
            continue;
        }
        let author: String = escape_tags(&comment.author)
            .chars()
            .take(FOLLOWUP_AUTHOR_MAX_CHARS)
            .collect();
        // 预算、截断与说明里的字数一律按转义后的正文算：`wrap_untrusted_clipped` 截的是转义后的正文，
        // 按转义前算会让含伪造边界标签的评论尾部被静默截掉。重复转义无害（`&lt;` 不再匹配）。
        let escaped = escape_tags(&comment.body);
        let total = escaped.chars().count();
        let kept = total.min(budget);
        budget -= kept;
        out.push(format!("- {LABEL_AUTHOR}{author}"));
        out.push(wrap_untrusted_clipped(&escaped, true, kept));
        if kept < total {
            out.push(format!(
                "（这条评论共 {total} 字，已截断，只保留前 {kept} 字）"
            ));
        }
    }
    if dropped + fetched.over_limit > 0 {
        out.push(format!(
            "另有 {} 条评论超出附带上限，没有附上；需要时请到来源链接查看。",
            dropped + fetched.over_limit
        ));
    }
    if fetched.failed > 0 {
        out.push(format!(
            "有 {} 条评论未能取回；需要时请到来源链接查看。",
            fetched.failed
        ));
    }
    Some(out.join("\n"))
}
