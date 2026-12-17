//! Q-165：跟随 GitHub CLI 登录的账号核对不了 gh 时，什么时候开始提示、提示什么原因、什么时候清掉。
//! 用的都是单独建的记录和显式给的时刻，不碰进程里那份全局记录，也不起子进程。

use std::time::{Duration, Instant};

use super::cli::CliRunError;
use super::constants as c;
use super::gh_reference::GhLogin;
use super::gh_reference_health::{annotate_with, issue_of, HealthLog};
use super::tests::{fixture, seed, Fixture, TOKEN};
use super::tests_mock::MockServer;
use super::types::{
    ForgeAccountInfo, ForgeAccountOrigin, ForgeCliCheckIssue as Issue, ForgePlatform,
};

const ENTRY: &str = "forge|user|github/github.com/alice";
/// 两次核对之间隔的时间：远小于「太久没成功」的门槛。
const STEP: Duration = Duration::from_secs(60);

/// 连着记 `times` 次核对不了，每次隔 [`STEP`]；返回最后一次的时刻。
fn fail_times(log: &mut HealthLog, issue: Issue, times: u32, from: Instant) -> Instant {
    let mut at = from;
    for _ in 0..times {
        at += STEP;
        log.record_failure(ENTRY, issue, at);
    }
    at
}

#[test]
fn warns_only_after_enough_consecutive_failures() {
    let mut log = HealthLog::default();
    let start = Instant::now();
    assert_eq!(log.issue(ENTRY, start), None, "没有记录时不提示");
    let at = fail_times(
        &mut log,
        Issue::Timeout,
        c::GH_CHECK_WARN_FAILURES - 1,
        start,
    );
    assert_eq!(log.issue(ENTRY, at), None, "次数还不够");
    let at = fail_times(&mut log, Issue::NotInstalled, 1, at);
    assert_eq!(
        log.issue(ENTRY, at),
        Some(Issue::NotInstalled),
        "够次数了，原因取最近一次的"
    );
    assert_eq!(log.issue("forge|user|github/github.com/bob", at), None);
}

#[test]
fn an_answer_from_gh_clears_the_warning_and_restarts_the_count() {
    let mut log = HealthLog::default();
    let start = Instant::now();
    let at = fail_times(&mut log, Issue::Failed, c::GH_CHECK_WARN_FAILURES, start);
    assert_eq!(log.issue(ENTRY, at), Some(Issue::Failed));
    log.record_ok(ENTRY, at + STEP);
    assert_eq!(log.issue(ENTRY, at + STEP), None);
    let at = fail_times(&mut log, Issue::Failed, 1, at + STEP);
    assert_eq!(log.issue(ENTRY, at), None, "清零之后重新数");
}

#[test]
fn warns_when_the_last_success_is_too_long_ago_even_with_few_failures() {
    let mut log = HealthLog::default();
    let ok_at = Instant::now();
    log.record_ok(ENTRY, ok_at);
    let failed_at = fail_times(&mut log, Issue::Timeout, 1, ok_at);
    assert_eq!(log.issue(ENTRY, failed_at), None);
    let just_before = ok_at + c::GH_CHECK_WARN_AFTER - STEP;
    assert_eq!(log.issue(ENTRY, just_before), None);
    assert_eq!(
        log.issue(ENTRY, ok_at + c::GH_CHECK_WARN_AFTER),
        Some(Issue::Timeout),
        "只失败过一次，但距上次成功已经够久"
    );
}

#[test]
fn without_any_success_the_clock_starts_at_the_first_failure() {
    let mut log = HealthLog::default();
    let start = Instant::now();
    let first = fail_times(&mut log, Issue::NotInstalled, 1, start);
    assert_eq!(
        log.issue(ENTRY, first + c::GH_CHECK_WARN_AFTER - STEP),
        None
    );
    assert_eq!(
        log.issue(ENTRY, first + c::GH_CHECK_WARN_AFTER),
        Some(Issue::NotInstalled)
    );
}

#[test]
fn only_a_gh_that_could_not_answer_counts_and_the_reason_follows_the_run_error() {
    let cases = [
        (Some(CliRunError::NotFound), Issue::NotInstalled),
        (Some(CliRunError::Timeout), Issue::Timeout),
        (Some(CliRunError::Io), Issue::Failed),
        // gh 跑完了但没读出令牌（版本过旧、别的报错），或主机名交不给 gh。
        (None, Issue::Failed),
    ];
    for (run_error, expected) in cases {
        assert_eq!(issue_of(&GhLogin::Unavailable, run_error), Some(expected));
    }
    // gh 答复了就不算核对不了，不管答的是什么。
    for login in [
        GhLogin::Token(TOKEN.into()),
        GhLogin::NotLoggedIn,
        GhLogin::ShortLived,
    ] {
        assert_eq!(issue_of(&login, None), None);
    }
}

fn following(fx: &Fixture, login: &str) -> ForgeAccountInfo {
    let mut account = seed(fx, ForgePlatform::Github, "github.com", login);
    account.origin = ForgeAccountOrigin::GhReference;
    fx.store.save(account.clone(), TOKEN).unwrap();
    account
}

#[tokio::test]
async fn only_following_accounts_that_are_still_connected_get_the_warning() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let alice = following(&fx, "alice");
    let mut detached = following(&fx, "bob");
    detached.reauth_required = true;
    // 普通账号；带着一个不该有的旧值，看它会不会被改回 `None`。
    let mut copy = seed(&fx, ForgePlatform::Github, "github.com", "carol");
    copy.cli_check_issue = Some(Issue::Timeout);
    let quiet = following(&fx, "dave");

    let mut log = HealthLog::default();
    let start = Instant::now();
    let mut at = start;
    for account in [&alice, &detached, &copy] {
        let entry = fx.store.entry_name(&account.key);
        for _ in 0..c::GH_CHECK_WARN_FAILURES {
            at += STEP;
            log.record_failure(&entry, Issue::NotInstalled, at);
        }
    }
    let listed = annotate_with(&log, &fx.store, vec![alice, detached, copy, quiet], at);
    let issues: Vec<_> = listed.iter().map(|a| a.cli_check_issue).collect();
    assert_eq!(
        issues,
        vec![Some(Issue::NotInstalled), None, None, None],
        "依次是：跟随且核对不了、已停用、普通账号、跟随但没有失败记录"
    );
}

#[test]
fn the_warning_is_serialized_only_when_present_and_old_index_entries_read_as_none() {
    let round_trip = |issue| {
        let mut account: ForgeAccountInfo = serde_json::from_value(serde_json::json!({
            "key": "github/github.com/alice",
            "platform": "github",
            "host": "github.com",
            "login": "alice",
            "scopes": null,
            "missingScopes": [],
            "allowInsecureHttp": false,
            "tokenMask": "gho_****",
            "addedAt": "2026-01-01T00:00:00Z"
        }))
        .unwrap();
        assert_eq!(account.cli_check_issue, None, "旧索引没有这个键");
        account.cli_check_issue = issue;
        serde_json::to_string(&account).unwrap()
    };
    // 没有提示时不出这个键：账号索引里存的都是没有提示的账号，文件内容不变。
    assert!(!round_trip(None).contains("cliCheckIssue"));
    assert!(round_trip(Some(Issue::NotInstalled)).contains("\"cliCheckIssue\":\"not_installed\""));
    assert!(round_trip(Some(Issue::Timeout)).contains("\"cliCheckIssue\":\"timeout\""));
    assert!(round_trip(Some(Issue::Failed)).contains("\"cliCheckIssue\":\"failed\""));
}
