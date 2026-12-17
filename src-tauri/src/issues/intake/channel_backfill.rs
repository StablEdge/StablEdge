//! 飞书派任务的离线补拉（§3、§9-3）：经远端控制的飞书账号拉勾选任务群的历史。
//!
//! - 连上时（选定账号从不可达变为可达：进程活着且该账号不在降级账本里；别的账号降级不算）
//!   立即补一轮，之后每 [`BACKFILL_INTERVAL_MS`] 一轮；
//!   一轮里群逐个串行补拉，群与群之间隔 [`BACKFILL_CHAT_GAP_MS`]。
//! - 起点在**发出请求那一刻**定下：游标 `feishu:<chat>` 减去回退量，没有游标时往回看
//!   [`INITIAL_LOOKBACK_MS`]；补拉途中游标再怎么动都不影响这次请求。
//! - 补到的消息作为入站帧先经渠道钩子入列（带 backfill 标记，不跑远端对话），结果帧排在它们
//!   后面才到；只有结果为 completed 才用 `max_create_time_ms` 推进游标（只前进）。
//!   `truncated=true` 时从刚推进到的位置立即再拉。实时消息不推进游标：刚连上、补拉还没发出时
//!   来的一条实时消息若推进了游标，前面那一段就再也补不回来。
//! - 被限流（230020 / 429，连接器标为 retryable）按 [`BACKFILL_RATE_LIMIT_BACKOFF_MS`] 退避，
//!   期间不补拉、不推进游标；没授予 `im:message.group_msg` 时关闭补拉直到重新连上；单个群的
//!   具名错误（保密群、机器人不在群里等）记进状态，供 `issue_intake_check` 报出。
//!
//! 实际发请求抽象成 [`BackfillPort`]：生产经 channel（见 `channel::backfill`），测试注入假实现。

use super::channel_constants::{
    BACKFILL_INTERVAL_MS, BACKFILL_MAX_PAGES, BACKFILL_MAX_ROUNDS_PER_CHAT,
    BACKFILL_PEER_TYPE_GROUP, BACKFILL_RATE_LIMIT_BACKOFF_MS, BACKFILL_REQUEST_PREFIX,
    BACKFILL_ROUND_STOP_CODES, BACKFILL_SCOPE_MISSING,
};
use super::constants::{CURSOR_REWIND_MS, FEISHU_TEAM_ONLY, INITIAL_LOOKBACK_MS};
use super::settings::{self, IntakeSettings};
use super::store;
use super::types::IntakeSource;
use crate::channel::generated_backfill_request::ChannelBackfillRequest;
use crate::channel::generated_backfill_result::{ChannelBackfillResult, ChannelBackfillStatus};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_STORE_FAILED};
use futures_util::future::BoxFuture;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

/// 经渠道发一次补拉并等结果帧。
pub trait BackfillPort: Send + Sync {
    /// 设置里选定的这个账号能不能补拉：连接器进程活着、且该账号不在降级账本里。
    fn account_connected(&self, account_id: &str) -> BoxFuture<'_, bool>;
    fn backfill(
        &self,
        request: ChannelBackfillRequest,
    ) -> BoxFuture<'_, Result<ChannelBackfillResult, &'static str>>;
}

/// 对外可见的补拉状态（本进程内），`issue_intake_check` 据此报具名问题。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BackfillStatus {
    /// 没授予 `im:message.group_msg`：补拉已关闭，关机期间的消息不会补回。
    pub scope_missing: bool,
    /// 群 → 最近一次补拉失败的错误码（成功一次即清掉）。
    pub chat_errors: BTreeMap<String, String>,
    /// 被限流时，退避到什么时候。
    pub backoff_until: Option<i64>,
}

static STATUS: Mutex<Option<BackfillStatus>> = Mutex::new(None);

pub fn status() -> BackfillStatus {
    STATUS
        .lock()
        .ok()
        .and_then(|s| s.clone())
        .unwrap_or_default()
}

/// 把调度状态公布给 `issue_intake_check`（运行时循环每一步后调用）。
pub fn publish(status: &BackfillStatus) {
    if let Ok(mut slot) = STATUS.lock() {
        *slot = Some(status.clone());
    }
}

fn store_err(message: String) -> IssueError {
    IssueError::new(ISSUE_STORE_FAILED, message)
}

/// 游标键：`feishu:<chat>`。
pub fn cursor_key(chat: &str) -> String {
    format!("{}:{chat}", IntakeSource::Feishu.as_str())
}

/// 这次补拉的起点（发请求时定下）。
pub fn since_for(user_root: &Path, chat: &str, now: i64) -> IssueResult<i64> {
    let conn = crate::issues::store::open(user_root).map_err(store_err)?;
    let cursor = store::cursor(&conn, &cursor_key(chat))?;
    Ok(cursor
        .map_or(now - INITIAL_LOOKBACK_MS, |c| c - CURSOR_REWIND_MS)
        .max(0))
}

pub fn request_for(account_id: &str, chat: &str, since_ms: i64) -> ChannelBackfillRequest {
    ChannelBackfillRequest {
        schema_version: 1,
        request_id: format!("{BACKFILL_REQUEST_PREFIX}{}", uuid::Uuid::new_v4()),
        account_id: account_id.to_owned(),
        peer_id: chat.to_owned(),
        since_ms,
        max_pages: BACKFILL_MAX_PAGES,
        peer_type: Some(BACKFILL_PEER_TYPE_GROUP.to_owned()),
    }
}

/// 一次补拉的结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatOutcome {
    /// 拉完了；`next` 为 `Some` 表示被截断，从这里接着拉。
    Done {
        next: Option<i64>,
    },
    RateLimited,
    ScopeMissing,
    /// 这个群拉不了（保密群、机器人不在群里、平台报错）：记下错误码，其他群照常。
    Failed(String),
}

/// 结果帧 → 结论；completed 时推进游标（只前进）。
pub fn apply(
    user_root: &Path,
    chat: &str,
    since_ms: i64,
    result: &ChannelBackfillResult,
    now: i64,
) -> IssueResult<ChatOutcome> {
    if result.status != ChannelBackfillStatus::Completed {
        let code = result.error_code.clone().unwrap_or_default();
        return Ok(if code == BACKFILL_SCOPE_MISSING {
            ChatOutcome::ScopeMissing
        } else if result.retryable {
            ChatOutcome::RateLimited
        } else {
            ChatOutcome::Failed(code)
        });
    }
    if let Some(high) = result.max_create_time_ms {
        let conn = crate::issues::store::open(user_root).map_err(store_err)?;
        store::advance_cursor(&conn, &cursor_key(chat), high, now)?;
    }
    // 截断但没有往前走（没有更晚的消息时间）就别再拉，免得原地打转。
    let next = result
        .max_create_time_ms
        .filter(|high| result.truncated == Some(true) && *high > since_ms);
    Ok(ChatOutcome::Done { next })
}

fn backoff_ms(failures: usize) -> i64 {
    let index = failures.saturating_sub(1);
    BACKFILL_RATE_LIMIT_BACKOFF_MS
        .get(index)
        .or_else(|| BACKFILL_RATE_LIMIT_BACKOFF_MS.last())
        .copied()
        .unwrap_or_default()
}

/// 补拉调度的状态：一台设备一份，跟着运行时循环走。
#[derive(Debug, Default)]
pub struct Scheduler {
    /// 上一步看到已连上的账号；换账号或从未连上变为连上都算「刚连上」。
    connected: Option<String>,
    next_due: i64,
    rate_failures: usize,
    status: BackfillStatus,
}

/// 这一轮要补的群；不该补（没开、未选飞书账号，或 [`FEISHU_TEAM_ONLY`] 为真时的个人版）时为空。
fn chats(s: &IntakeSettings, team: bool) -> Vec<String> {
    if (FEISHU_TEAM_ONLY && !team) || !s.feishu.enabled || !s.feishu.uses_channel() {
        return Vec::new();
    }
    s.feishu.chat_ids.clone()
}

impl Scheduler {
    pub fn status(&self) -> &BackfillStatus {
        &self.status
    }

    /// 看一眼连接、到期就补一轮。返回这一轮是否真的跑了。
    pub async fn step(
        &mut self,
        port: &dyn BackfillPort,
        user_root: &Path,
        team: bool,
        now: i64,
        gap: Duration,
    ) -> IssueResult<bool> {
        let s = {
            let conn = crate::issues::store::open(user_root).map_err(store_err)?;
            settings::load(&conn)?
        };
        // 按账号判断：别的账号降级不挡这个账号的补拉。
        let account_id = s.feishu.account_id.trim();
        if !port.account_connected(account_id).await {
            self.connected = None;
            return Ok(false);
        }
        if self.connected.as_deref() != Some(account_id) {
            // 刚连上：立即补一轮；上次连接里「缺权限」的结论作废，重新探一次。
            self.connected = Some(account_id.to_owned());
            self.next_due = now;
            self.status.scope_missing = false;
        }
        let backing_off = self.status.backoff_until.is_some_and(|until| now < until);
        if now < self.next_due || backing_off || self.status.scope_missing {
            return Ok(false);
        }
        self.status.backoff_until = None;
        let chats = chats(&s, team);
        self.next_due = now + BACKFILL_INTERVAL_MS;
        self.status
            .chat_errors
            .retain(|chat, _| chats.contains(chat));
        for (index, chat) in chats.iter().enumerate() {
            if index > 0 && !gap.is_zero() {
                tokio::time::sleep(gap).await;
            }
            if !self
                .pull_chat(port, user_root, account_id, chat, now)
                .await?
            {
                break;
            }
        }
        Ok(true)
    }

    /// 补一个群（含截断后的连拉）。返回 `false` 表示这一轮该停了（限流、缺权限、
    /// [`BACKFILL_ROUND_STOP_CODES`] 里的连接级错误）；其余发送错误只记到这个群。
    async fn pull_chat(
        &mut self,
        port: &dyn BackfillPort,
        user_root: &Path,
        account_id: &str,
        chat: &str,
        now: i64,
    ) -> IssueResult<bool> {
        let mut since = since_for(user_root, chat, now)?;
        for _ in 0..BACKFILL_MAX_ROUNDS_PER_CHAT {
            let result = match port.backfill(request_for(account_id, chat, since)).await {
                Ok(result) => result,
                Err(code) => {
                    self.status
                        .chat_errors
                        .insert(chat.to_owned(), code.to_owned());
                    return Ok(!BACKFILL_ROUND_STOP_CODES.contains(&code));
                }
            };
            match apply(user_root, chat, since, &result, now)? {
                ChatOutcome::Done { next } => {
                    self.rate_failures = 0;
                    self.status.chat_errors.remove(chat);
                    let Some(next) = next else {
                        return Ok(true);
                    };
                    since = next;
                }
                ChatOutcome::RateLimited => {
                    self.rate_failures += 1;
                    self.status.backoff_until = Some(now + backoff_ms(self.rate_failures));
                    return Ok(false);
                }
                ChatOutcome::ScopeMissing => {
                    self.status.scope_missing = true;
                    return Ok(false);
                }
                ChatOutcome::Failed(code) => {
                    self.status.chat_errors.insert(chat.to_owned(), code);
                    return Ok(true);
                }
            }
        }
        Ok(true)
    }
}
