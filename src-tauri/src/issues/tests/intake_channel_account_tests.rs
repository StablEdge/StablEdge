//! 多账号下补拉与校验按账号判断连通：别的账号降级不挡选定账号的补拉、不报整条链路不可用；
//! 单个群被拒只记到该群，连接级错误才停掉整轮。

use super::fixtures::NOW;
use super::intake_channel_backfill_tests::{
    completed, cursor, settings_two_groups, setup, SECOND_GROUP,
};
use super::intake_channel_check_tests::{config, health};
use super::intake_channel_hook_tests::{feishu_settings, APP, TASK_GROUP};
use crate::channel::account_inbound::AccountInboundStatus;
use crate::channel::backfill::{
    CHANNEL_ACCOUNT_DISABLED, CHANNEL_BACKFILL_TIMEOUT, CHANNEL_CONNECTOR_UNAVAILABLE,
    CHANNEL_DISABLED, CHANNEL_INBOUND_DENIED,
};
use crate::channel::generated_backfill_request::ChannelBackfillRequest;
use crate::channel::generated_backfill_result::ChannelBackfillResult;
use crate::channel::generated_status::ConnectorLifecycleState;
use crate::issues::codes::{ISSUE_INTAKE_CHANNEL_DEGRADED, ISSUE_INTAKE_CHANNEL_NOT_CONNECTED};
use crate::issues::intake::channel_backfill::{BackfillPort, BackfillStatus, Scheduler};
use crate::issues::intake::channel_check::check_accounts;
use crate::issues::intake::channel_constants::{BACKFILL_INTERVAL_MS, BACKFILL_ROUND_STOP_CODES};
use crate::issues::intake::credentials::IntakeCheckProblem;
use futures_util::future::BoxFuture;
use std::collections::{BTreeSet, VecDeque};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

const OTHER_APP: &str = "cli_other";
const LARK: &str = "lark";
const CONNECT_FAILED: &str = "CHANNEL_PROVIDER_LARK_CONNECT_FAILED";

type Answer = Result<ChannelBackfillResult, &'static str>;

/// 假渠道：进程一直活着，按账号记哪些在降级账本里；补拉按顺序回预设结果。
struct AccountPort {
    degraded: Mutex<BTreeSet<String>>,
    answers: Mutex<VecDeque<Answer>>,
    seen: Mutex<Vec<ChannelBackfillRequest>>,
}

impl AccountPort {
    fn new(degraded: &[&str], answers: Vec<Answer>) -> Self {
        Self {
            degraded: Mutex::new(degraded.iter().map(|id| (*id).to_owned()).collect()),
            answers: Mutex::new(answers.into()),
            seen: Mutex::new(Vec::new()),
        }
    }

    fn set_degraded(&self, account_id: &str, down: bool) {
        let mut set = self.degraded.lock().unwrap();
        if down {
            set.insert(account_id.to_owned());
        } else {
            set.remove(account_id);
        }
    }

    fn peers(&self) -> Vec<String> {
        let seen = self.seen.lock().unwrap();
        seen.iter().map(|r| r.peer_id.clone()).collect()
    }
}

impl BackfillPort for AccountPort {
    fn account_connected(&self, account_id: &str) -> BoxFuture<'_, bool> {
        let up = !self.degraded.lock().unwrap().contains(account_id);
        Box::pin(async move { up })
    }

    fn backfill(&self, request: ChannelBackfillRequest) -> BoxFuture<'_, Answer> {
        let answer = self.answers.lock().unwrap().pop_front();
        let (request_id, peer) = (request.request_id.clone(), request.peer_id.clone());
        self.seen.lock().unwrap().push(request);
        Box::pin(async move {
            answer
                .unwrap_or_else(|| Ok(completed(Some(NOW - 10), false)))
                .map(|mut r| {
                    r.request_id = request_id;
                    r.peer_id = peer;
                    r
                })
        })
    }
}

async fn step(scheduler: &mut Scheduler, port: &AccountPort, root: &Path, now: i64) -> bool {
    scheduler
        .step(port, root, true, now, Duration::ZERO)
        .await
        .unwrap()
}

fn chat_error<'a>(status: &'a BackfillStatus, chat: &str) -> Option<&'a str> {
    status.chat_errors.get(chat).map(String::as_str)
}

#[tokio::test]
async fn another_account_degrading_does_not_stop_the_selected_accounts_backfill() {
    let dir = setup(&settings_two_groups());
    let port = AccountPort::new(&[OTHER_APP], Vec::new());
    let mut scheduler = Scheduler::default();
    assert!(step(&mut scheduler, &port, dir.path(), NOW).await);
    assert_eq!(port.peers(), [TASK_GROUP, SECOND_GROUP]);
    let seen = port.seen.lock().unwrap().clone();
    assert!(seen.iter().all(|r| r.account_id == APP));
}

#[tokio::test]
async fn the_selected_account_degrading_pauses_backfill_and_recovery_backfills_at_once() {
    let dir = setup(&feishu_settings());
    let port = AccountPort::new(&[], Vec::new());
    let mut scheduler = Scheduler::default();
    assert!(step(&mut scheduler, &port, dir.path(), NOW).await);
    assert_eq!(port.peers().len(), 1);

    port.set_degraded(APP, true);
    let due = NOW + BACKFILL_INTERVAL_MS;
    assert!(!step(&mut scheduler, &port, dir.path(), due).await);
    assert_eq!(port.peers().len(), 1, "选定账号降级时不补拉");

    // 恢复后不等下一个周期，立即补一轮。
    port.set_degraded(APP, false);
    let recovered = NOW + BACKFILL_INTERVAL_MS + 1;
    assert!(step(&mut scheduler, &port, dir.path(), recovered).await);
    assert_eq!(port.peers().len(), 2);
}

#[tokio::test]
async fn a_denied_first_group_does_not_block_the_groups_after_it() {
    let dir = setup(&settings_two_groups());
    let port = AccountPort::new(
        &[],
        vec![
            Err(CHANNEL_INBOUND_DENIED),
            Ok(completed(Some(NOW - 10), false)),
        ],
    );
    let mut scheduler = Scheduler::default();
    assert!(step(&mut scheduler, &port, dir.path(), NOW).await);
    assert_eq!(port.peers(), [TASK_GROUP, SECOND_GROUP]);
    assert_eq!(cursor(dir.path(), TASK_GROUP), None);
    assert_eq!(cursor(dir.path(), SECOND_GROUP), Some(NOW - 10));
    assert_eq!(
        chat_error(scheduler.status(), TASK_GROUP),
        Some(CHANNEL_INBOUND_DENIED)
    );
    assert_eq!(chat_error(scheduler.status(), SECOND_GROUP), None);
}

#[tokio::test]
async fn a_disabled_account_is_recorded_per_group_and_the_round_continues() {
    let dir = setup(&settings_two_groups());
    let port = AccountPort::new(&[], vec![Err(CHANNEL_ACCOUNT_DISABLED)]);
    let mut scheduler = Scheduler::default();
    step(&mut scheduler, &port, dir.path(), NOW).await;
    assert_eq!(port.peers(), [TASK_GROUP, SECOND_GROUP]);
    assert_eq!(
        chat_error(scheduler.status(), TASK_GROUP),
        Some(CHANNEL_ACCOUNT_DISABLED)
    );
}

#[tokio::test]
async fn connection_level_errors_stop_the_whole_round() {
    let codes = [
        CHANNEL_CONNECTOR_UNAVAILABLE,
        CHANNEL_BACKFILL_TIMEOUT,
        CHANNEL_DISABLED,
    ];
    assert_eq!(
        codes.as_slice(),
        BACKFILL_ROUND_STOP_CODES,
        "循环里的码要和 BACKFILL_ROUND_STOP_CODES 完全一致"
    );
    for code in codes {
        let dir = setup(&settings_two_groups());
        let port = AccountPort::new(&[], vec![Err(code)]);
        let mut scheduler = Scheduler::default();
        step(&mut scheduler, &port, dir.path(), NOW).await;
        assert_eq!(port.peers(), [TASK_GROUP], "{code} 后其余的群这一轮不拉");
        assert_eq!(chat_error(scheduler.status(), TASK_GROUP), Some(code));
        assert_eq!(cursor(dir.path(), SECOND_GROUP), None);
    }
}

fn down(account_id: &str, code: &str) -> AccountInboundStatus {
    AccountInboundStatus {
        provider: LARK.into(),
        account_id: account_id.into(),
        error_code: code.into(),
    }
}

fn named(code: &str, target: Option<&str>, detail: Option<&str>) -> IntakeCheckProblem {
    IntakeCheckProblem {
        code: code.into(),
        target: target.map(str::to_owned),
        detail: detail.map(str::to_owned),
    }
}

#[test]
fn check_names_the_selected_account_when_it_is_degraded() {
    let degraded = health(ConnectorLifecycleState::Degraded, Some(CONNECT_FAILED));
    let accounts = [down(APP, CONNECT_FAILED)];
    let feishu = feishu_settings().feishu;
    let result = check_accounts(
        &feishu,
        &config(&[TASK_GROUP]),
        &degraded,
        &accounts,
        &BackfillStatus::default(),
    );
    assert!(!result.ok);
    assert_eq!(
        result.problems,
        vec![named(
            ISSUE_INTAKE_CHANNEL_DEGRADED,
            Some(APP),
            Some(CONNECT_FAILED)
        )]
    );
}

#[test]
fn check_passes_when_only_another_account_is_degraded() {
    let degraded = health(ConnectorLifecycleState::Degraded, Some(CONNECT_FAILED));
    let accounts = [down(OTHER_APP, CONNECT_FAILED)];
    let feishu = feishu_settings().feishu;
    let channel = config(&[TASK_GROUP]);
    let none = BackfillStatus::default();
    let result = check_accounts(&feishu, &channel, &degraded, &accounts, &none);
    assert!(result.ok, "别的账号掉线不算链路不可用");

    // 进程停了：账本里的陈旧条目不作数，照旧报没连上。
    let stopped = health(ConnectorLifecycleState::Backoff, Some(CONNECT_FAILED));
    let result = check_accounts(&feishu, &channel, &stopped, &accounts, &none);
    assert_eq!(
        result.problems,
        vec![named(
            ISSUE_INTAKE_CHANNEL_NOT_CONNECTED,
            None,
            Some(CONNECT_FAILED)
        )]
    );
}
