//! 「跟随 GitHub CLI 登录」的账号：核对不了 gh 的登录状态时记一笔，够多或够久了提示用户（Q-165）。
//!
//! gh 跑不起来（没安装、超时、读取失败）时这次核对不了，令牌照旧沿用上次读到的（见
//! [`super::gh_reference`]）。偶尔一两次不提示；连续 [`c::GH_CHECK_WARN_FAILURES`] 次，或距上次核对成功
//! 超过 [`c::GH_CHECK_WARN_AFTER`]，读账号列表时在账号上带出原因（[`annotate`]），账号卡和总览据此显示
//! 「无法核对 GitHub CLI 的登录状态」。gh 一答复——不管答的是有令牌、没登录还是短期令牌——就清零。
//!
//! - 记录只在内存里，按 Keyring 条目名分账号，重启后重新计。本次启动后还没核对成功过的账号，
//!   「上次成功」从这一轮第一次核对不了的时刻算起。
//! - 只管 gh 自己答不了的情况。gh 给了新令牌、但平台这会儿连不上所以确认不了是谁，不算在内。
//! - 核对只在用到这个账号时才发生，所以提示出现的时机跟着使用走，不是定时巡检。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use super::cli::CliRunError;
use super::constants as c;
use super::gh_reference::GhLogin;
use super::store::AccountStore;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeCliCheckIssue};

/// 这一轮连着核对不了的情况。
struct Failing {
    since: Instant,
    count: u32,
    /// 最近一次的原因。
    issue: ForgeCliCheckIssue,
}

#[derive(Default)]
struct Health {
    last_ok: Option<Instant>,
    failing: Option<Failing>,
}

/// 各账号（按 Keyring 条目名）的核对记录。
#[derive(Default)]
pub struct HealthLog(HashMap<String, Health>);

impl HealthLog {
    /// gh 答复了：清掉这一轮的失败。
    pub fn record_ok(&mut self, entry: &str, now: Instant) {
        let health = self.0.entry(entry.to_string()).or_default();
        health.last_ok = Some(now);
        health.failing = None;
    }

    /// 这次核对不了。
    pub fn record_failure(&mut self, entry: &str, issue: ForgeCliCheckIssue, now: Instant) {
        let health = self.0.entry(entry.to_string()).or_default();
        let failing = health.failing.get_or_insert(Failing {
            since: now,
            count: 0,
            issue,
        });
        failing.count = failing.count.saturating_add(1);
        failing.issue = issue;
    }

    /// 该不该提示；该提示时给出最近一次的原因。
    pub fn issue(&self, entry: &str, now: Instant) -> Option<ForgeCliCheckIssue> {
        let health = self.0.get(entry)?;
        let failing = health.failing.as_ref()?;
        let last_ok = health.last_ok.unwrap_or(failing.since);
        let too_long = now.saturating_duration_since(last_ok) >= c::GH_CHECK_WARN_AFTER;
        (failing.count >= c::GH_CHECK_WARN_FAILURES || too_long).then_some(failing.issue)
    }
}

static LOG: LazyLock<Mutex<HealthLog>> = LazyLock::new(Default::default);

/// 向 gh 问到的结果算不算「核对不了」，是的话是哪一种。`run_error` 是子进程没跑起来或没跑完的原因。
pub fn issue_of(login: &GhLogin, run_error: Option<CliRunError>) -> Option<ForgeCliCheckIssue> {
    if !matches!(login, GhLogin::Unavailable) {
        return None;
    }
    Some(match run_error {
        Some(CliRunError::NotFound) => ForgeCliCheckIssue::NotInstalled,
        Some(CliRunError::Timeout) => ForgeCliCheckIssue::Timeout,
        Some(CliRunError::Io) | None => ForgeCliCheckIssue::Failed,
    })
}

/// 记下一次核对的结果：`None` 是 gh 答复了，`Some` 是核对不了及其原因。
pub fn record(entry: &str, issue: Option<ForgeCliCheckIssue>) {
    let now = Instant::now();
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    match issue {
        Some(issue) => {
            tracing::info!(target: c::LOG_TARGET, stage = "gh_reference", ?issue, "gh check failed");
            log.record_failure(entry, issue, now);
        }
        None => log.record_ok(entry, now),
    }
}

/// 按 `log` 给账号列表填上提示。只有跟随 GitHub CLI 登录、且没被停用的账号才可能有；
/// 其余一律写成 `None`。
pub fn annotate_with(
    log: &HealthLog,
    store: &AccountStore,
    mut accounts: Vec<ForgeAccountInfo>,
    now: Instant,
) -> Vec<ForgeAccountInfo> {
    for account in &mut accounts {
        let following = account.origin == ForgeAccountOrigin::GhReference;
        account.cli_check_issue = if following && !account.reauth_required {
            log.issue(&store.entry_name(&account.key), now)
        } else {
            None
        };
    }
    accounts
}

/// 给要交给界面的账号列表填上提示（账号列表命令、连接与账号中心的总览都经这里）。
pub fn annotate(store: &AccountStore, accounts: Vec<ForgeAccountInfo>) -> Vec<ForgeAccountInfo> {
    let log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    annotate_with(&log, store, accounts, Instant::now())
}
