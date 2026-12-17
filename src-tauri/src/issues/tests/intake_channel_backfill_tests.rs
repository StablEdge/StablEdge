//! 飞书派任务的离线补拉：起点、游标只在 completed 时推进、截断连拉、限流退避、缺权限关闭、
//! 撤销放行不补、个人版跟随 FEISHU_TEAM_ONLY；以及补拉到的消息经钩子只入列一次、只回执一次。

use super::fixtures::NOW;
use super::intake_channel_hook_tests::{feishu_settings, signal, APP, MEMBER, TASK_GROUP};
use super::intake_fixtures::*;
use crate::channel::generated_backfill_request::ChannelBackfillRequest;
use crate::channel::generated_backfill_result::{ChannelBackfillResult, ChannelBackfillStatus};
use crate::channel::intake_hook::{Claim, InboundSignal};
use crate::issues::intake::channel_backfill::{cursor_key, BackfillPort, Scheduler};
use crate::issues::intake::channel_constants::{
    BACKFILL_INTERVAL_MS, BACKFILL_MAX_PAGES, BACKFILL_RATE_LIMIT_BACKOFF_MS,
    BACKFILL_SCOPE_MISSING,
};
use crate::issues::intake::channel_hook::ingest;
use crate::issues::intake::constants::{CURSOR_REWIND_MS, FEISHU_TEAM_ONLY, INITIAL_LOOKBACK_MS};
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::store;
use crate::issues::mandate::Policy;
use crate::issues::store as issue_store;
use futures_util::future::BoxFuture;
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

pub(super) const SECOND_GROUP: &str = "oc_ops";
const INTERVAL: i64 = BACKFILL_INTERVAL_MS;

/// 假渠道：按顺序回预设结果，记下收到的请求。
struct FakePort {
    connected: Mutex<bool>,
    answers: Mutex<VecDeque<Result<ChannelBackfillResult, &'static str>>>,
    seen: Mutex<Vec<ChannelBackfillRequest>>,
}

impl FakePort {
    fn new(answers: Vec<Result<ChannelBackfillResult, &'static str>>) -> Self {
        Self {
            connected: Mutex::new(true),
            answers: Mutex::new(answers.into()),
            seen: Mutex::new(Vec::new()),
        }
    }

    fn seen(&self) -> Vec<ChannelBackfillRequest> {
        self.seen.lock().unwrap().clone()
    }
}

impl BackfillPort for FakePort {
    fn account_connected(&self, _account_id: &str) -> BoxFuture<'_, bool> {
        let up = *self.connected.lock().unwrap();
        Box::pin(async move { up })
    }

    fn backfill(
        &self,
        request: ChannelBackfillRequest,
    ) -> BoxFuture<'_, Result<ChannelBackfillResult, &'static str>> {
        let answer = self.answers.lock().unwrap().pop_front();
        let request_id = request.request_id.clone();
        let peer = request.peer_id.clone();
        self.seen.lock().unwrap().push(request);
        Box::pin(async move {
            answer
                .unwrap_or_else(|| Ok(completed(None, false)))
                .map(|mut r| {
                    r.request_id = request_id;
                    r.peer_id = peer;
                    r
                })
        })
    }
}

pub(super) fn completed(high: Option<i64>, truncated: bool) -> ChannelBackfillResult {
    ChannelBackfillResult {
        schema_version: 1,
        request_id: String::new(),
        account_id: APP.into(),
        peer_id: String::new(),
        status: ChannelBackfillStatus::Completed,
        fetched_count: 1,
        max_create_time_ms: high,
        error_code: None,
        truncated: truncated.then_some(true),
        retryable: false,
        completed_at: NOW,
    }
}

fn failed(code: &str, retryable: bool) -> ChannelBackfillResult {
    ChannelBackfillResult {
        status: ChannelBackfillStatus::Failed,
        error_code: Some(code.into()),
        retryable,
        max_create_time_ms: None,
        ..completed(None, false)
    }
}

pub(super) fn settings_two_groups() -> IntakeSettings {
    let mut s = feishu_settings();
    s.feishu.chat_ids = vec![TASK_GROUP.into(), SECOND_GROUP.into()];
    s
}

pub(super) fn setup(s: &IntakeSettings) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    save(&issue_store::open(dir.path()).unwrap(), s);
    dir
}

pub(super) fn cursor(root: &Path, chat: &str) -> Option<i64> {
    let conn = issue_store::open(root).unwrap();
    store::cursor(&conn, &cursor_key(chat)).unwrap()
}

async fn step(scheduler: &mut Scheduler, port: &FakePort, root: &Path, now: i64) -> bool {
    scheduler
        .step(port, root, true, now, Duration::ZERO)
        .await
        .unwrap()
}

#[tokio::test]
async fn connecting_backfills_every_task_group_serially_from_the_cursor() {
    let dir = setup(&settings_two_groups());
    {
        let conn = issue_store::open(dir.path()).unwrap();
        store::advance_cursor(&conn, &cursor_key(TASK_GROUP), NOW - 5_000, NOW).unwrap();
    }
    let port = FakePort::new(vec![Ok(completed(Some(NOW - 10), false))]);
    let mut scheduler = Scheduler::default();
    assert!(step(&mut scheduler, &port, dir.path(), NOW).await);
    let seen = port.seen();
    let peers: Vec<&str> = seen.iter().map(|r| r.peer_id.as_str()).collect();
    assert_eq!(peers, [TASK_GROUP, SECOND_GROUP]);
    assert_eq!(seen[0].since_ms, NOW - 5_000 - CURSOR_REWIND_MS);
    assert_eq!(
        seen[1].since_ms,
        NOW - INITIAL_LOOKBACK_MS,
        "没有游标往回看一天"
    );
    assert_eq!(seen[0].account_id, APP);
    assert_eq!(seen[0].max_pages, BACKFILL_MAX_PAGES);
    assert!(seen[0].validate().is_ok());
    assert_eq!(cursor(dir.path(), TASK_GROUP), Some(NOW - 10));

    // 不到间隔不再补；到了间隔按周期再补一轮。
    assert!(!step(&mut scheduler, &port, dir.path(), NOW + 1).await);
    assert!(step(&mut scheduler, &port, dir.path(), NOW + INTERVAL).await);
    assert_eq!(port.seen().len(), 4);
}

#[tokio::test]
async fn task_groups_are_saved_and_backfilled_in_the_ticked_order() {
    let ticked = ["oc_zeta", "oc_alpha", "oc_mid"];
    let mut s = feishu_settings();
    s.feishu.chat_ids = vec![
        format!(" {} ", ticked[0]),
        ticked[1].into(),
        ticked[0].into(),
        ticked[2].into(),
    ];
    let dir = setup(&s);
    let saved = settings::load(&issue_store::open(dir.path()).unwrap()).unwrap();
    assert_eq!(
        saved.feishu.chat_ids, ticked,
        "只去空白与重复，不按字典序重排"
    );
    let port = FakePort::new(Vec::new());
    assert!(step(&mut Scheduler::default(), &port, dir.path(), NOW).await);
    let seen = port.seen();
    let peers: Vec<&str> = seen.iter().map(|r| r.peer_id.as_str()).collect();
    assert_eq!(peers, ticked);
}

#[tokio::test]
async fn the_cursor_only_moves_forward_and_only_on_completed() {
    let dir = setup(&feishu_settings());
    {
        let conn = issue_store::open(dir.path()).unwrap();
        store::advance_cursor(&conn, &cursor_key(TASK_GROUP), NOW, NOW).unwrap();
    }
    let port = FakePort::new(vec![
        Ok(failed("CHANNEL_PROVIDER_LARK_BACKFILL_FAILED", false)),
        Ok(completed(Some(NOW - 60_000), false)),
    ]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    assert_eq!(cursor(dir.path(), TASK_GROUP), Some(NOW), "失败不推进");
    assert_eq!(
        scheduler
            .status()
            .chat_errors
            .get(TASK_GROUP)
            .map(String::as_str),
        Some("CHANNEL_PROVIDER_LARK_BACKFILL_FAILED")
    );
    step(&mut scheduler, &port, dir.path(), NOW + INTERVAL).await;
    assert_eq!(cursor(dir.path(), TASK_GROUP), Some(NOW), "只前进不后退");
    assert!(scheduler.status().chat_errors.is_empty(), "成功一次即清掉");
}

#[tokio::test]
async fn the_since_of_a_request_is_fixed_when_it_is_sent() {
    let dir = setup(&feishu_settings());
    let port = FakePort::new(vec![Ok(completed(Some(NOW - 1_000), false))]);
    let mut scheduler = Scheduler::default();
    // 请求发出后（还没回结果）游标被别处推进，不影响已经发出的这次的起点。
    step(&mut scheduler, &port, dir.path(), NOW).await;
    let first = port.seen()[0].since_ms;
    assert_eq!(first, NOW - INITIAL_LOOKBACK_MS);
}

#[tokio::test]
async fn a_truncated_result_is_followed_immediately_from_where_it_stopped() {
    let dir = setup(&feishu_settings());
    let port = FakePort::new(vec![
        Ok(completed(Some(NOW - 30_000), true)),
        Ok(completed(Some(NOW - 1_000), false)),
    ]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    let seen = port.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].since_ms, NOW - 30_000);
    assert_eq!(cursor(dir.path(), TASK_GROUP), Some(NOW - 1_000));
}

#[tokio::test]
async fn rate_limits_back_off_without_moving_the_cursor() {
    let dir = setup(&settings_two_groups());
    let port = FakePort::new(vec![Ok(failed(
        "CHANNEL_PROVIDER_LARK_BACKFILL_RATE_LIMITED",
        true,
    ))]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    assert_eq!(port.seen().len(), 1, "限流后这一轮其余的群也不拉");
    assert_eq!(cursor(dir.path(), TASK_GROUP), None);
    let until = NOW + BACKFILL_RATE_LIMIT_BACKOFF_MS[0];
    assert_eq!(scheduler.status().backoff_until, Some(until));
    // 周期到了但还在退避里：不拉。
    let due = (NOW + INTERVAL).min(until - 1);
    assert!(!step(&mut scheduler, &port, dir.path(), due).await);
    assert!(step(&mut scheduler, &port, dir.path(), until.max(NOW + INTERVAL)).await);
}

#[tokio::test]
async fn a_missing_group_msg_scope_turns_backfill_off_until_reconnect() {
    let dir = setup(&feishu_settings());
    let port = FakePort::new(vec![Ok(failed(BACKFILL_SCOPE_MISSING, false))]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    assert!(scheduler.status().scope_missing);
    assert!(!step(&mut scheduler, &port, dir.path(), NOW + 10 * INTERVAL).await);
    assert_eq!(port.seen().len(), 1);
    *port.connected.lock().unwrap() = false;
    assert!(!step(&mut scheduler, &port, dir.path(), NOW + 11 * INTERVAL).await);
    *port.connected.lock().unwrap() = true;
    assert!(step(&mut scheduler, &port, dir.path(), NOW + 11 * INTERVAL + 1).await);
    assert!(!scheduler.status().scope_missing, "重新连上后再探一次");
}

#[tokio::test]
async fn nothing_is_backfilled_while_disconnected_unmigrated_or_in_personal_edition() {
    let dir = setup(&feishu_settings());
    let port = FakePort::new(Vec::new());
    *port.connected.lock().unwrap() = false;
    let mut scheduler = Scheduler::default();
    assert!(!step(&mut scheduler, &port, dir.path(), NOW).await);
    *port.connected.lock().unwrap() = true;
    // Q160：个人版补不补跟随 FEISHU_TEAM_ONLY（当前放开，个人版也补拉）。
    let personal_port = FakePort::new(Vec::new());
    let mut personal = Scheduler::default();
    personal
        .step(&personal_port, dir.path(), false, NOW, Duration::ZERO)
        .await
        .unwrap();
    assert_eq!(personal_port.seen().is_empty(), FEISHU_TEAM_ONLY, "个人版");
    let mut unselected = feishu_settings();
    unselected.feishu.account_id = String::new();
    let unselected_dir = setup(&unselected);
    step(&mut Scheduler::default(), &port, unselected_dir.path(), NOW).await;
    assert!(port.seen().is_empty());
}

#[tokio::test]
async fn a_revoked_group_fails_closed_and_is_named_in_the_status() {
    let dir = setup(&feishu_settings());
    let port = FakePort::new(vec![Err("CHANNEL_INBOUND_DENIED")]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    assert_eq!(cursor(dir.path(), TASK_GROUP), None);
    assert_eq!(
        scheduler
            .status()
            .chat_errors
            .get(TASK_GROUP)
            .map(String::as_str),
        Some("CHANNEL_INBOUND_DENIED")
    );
}

#[test]
fn a_backfilled_mention_queues_once_and_answers_once_across_both_paths() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = issue_store::open(dir.path()).unwrap();
    save(&conn, &feishu_settings());
    let live = signal(TASK_GROUP, MEMBER, "@_user_1 帮忙看下构建失败");
    let backfilled = InboundSignal {
        is_backfill: true,
        ..live.clone()
    };
    let policy = Policy::current();
    // 先被补拉到、再实时到达（关机时漏了推送、开机后另一台设备又转来一次）。
    let mut receipts = 0;
    for message in [&backfilled, &live, &backfilled] {
        let (claim, receipt) = ingest(&mut conn, true, &policy, NOW, message).unwrap();
        assert_eq!(claim, Claim::Claimed);
        receipts += usize::from(receipt.is_some());
    }
    assert_eq!(receipts, 1);
    assert_eq!(store::list(&conn, false).unwrap().len(), 1);
}
