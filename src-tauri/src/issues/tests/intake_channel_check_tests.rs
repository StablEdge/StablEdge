//! 飞书派任务走远端控制渠道时的连接校验：每种问题都报具名码和涉及的对象。

use super::fixtures::{db, NOW};
use super::intake_channel_hook_tests::{feishu_settings, signal, APP, MEMBER, TASK_GROUP};
use super::intake_fixtures::*;
use crate::channel::config::{ChannelConfig, ConnectorAccountConfig, ConnectorProvider};
use crate::channel::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use crate::channel::intake_hook::{Claim, InboundSignal};
use crate::issues::codes::{
    ISSUE_INTAKE_BACKFILL_FAILED, ISSUE_INTAKE_BACKFILL_SCOPE_MISSING,
    ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE, ISSUE_INTAKE_CHANNEL_DEGRADED,
    ISSUE_INTAKE_CHANNEL_NOT_CONNECTED, ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED,
    ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT, ISSUE_INTAKE_FEISHU_NOT_MIGRATED,
};
use crate::issues::intake::channel_backfill::BackfillStatus;
use crate::issues::intake::channel_check::check;
use crate::issues::intake::channel_constants::{BACKFILL_BOT_NOT_IN_CHAT, SCOPE_GROUP_MSG};
use crate::issues::intake::channel_hook::ingest;
use crate::issues::intake::credentials::{IntakeCheckProblem, IntakeConnectionCheck};
use crate::issues::intake::settings::FeishuIntakeSettings;
use crate::issues::mandate::Policy;

const BOT_INFO_FAILED: &str = "CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED";
const BACKFILL_FAILED: &str = "CHANNEL_PROVIDER_LARK_BACKFILL_FAILED";
const INBOUND_DENIED: &str = "CHANNEL_INBOUND_DENIED";

pub(super) fn config(allowed: &[&str]) -> ChannelConfig {
    ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: APP.into(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: allowed.iter().map(|peer| (*peer).into()).collect(),
            model_key: None,
            proxy_url: None,
        }],
    }
}

pub(super) fn health(state: ConnectorLifecycleState, error_code: Option<&str>) -> ConnectorStatus {
    ConnectorStatus {
        schema_version: 1,
        state,
        attempt: 0,
        pid: None,
        error_code: error_code.map(str::to_owned),
        retryable: false,
        updated_at: NOW,
    }
}

fn healthy() -> ConnectorStatus {
    health(ConnectorLifecycleState::Healthy, None)
}

fn feishu() -> FeishuIntakeSettings {
    feishu_settings().feishu
}

fn named(code: &str, target: Option<&str>, detail: Option<&str>) -> IntakeCheckProblem {
    IntakeCheckProblem {
        code: code.into(),
        target: target.map(str::to_owned),
        detail: detail.map(str::to_owned),
    }
}

fn run(
    config: &ChannelConfig,
    health: &ConnectorStatus,
    backfill: &BackfillStatus,
) -> IntakeConnectionCheck {
    check(&feishu(), config, health, backfill)
}

#[test]
fn an_admitted_group_on_a_healthy_connection_passes() {
    let result = run(
        &config(&[TASK_GROUP]),
        &healthy(),
        &BackfillStatus::default(),
    );
    assert!(result.ok);
    assert!(result.problems.is_empty());
    assert_eq!(result.identity.as_deref(), Some(APP));
}

#[test]
fn a_revoked_group_is_claimed_unqueued_unanswered_and_named_by_check() {
    // 钩子一侧：撤销放行后（peer_allowed=false）仍认领，不入列、不回执。
    let (_dir, mut conn) = db();
    save(&conn, &feishu_settings());
    let revoked = InboundSignal {
        peer_allowed: false,
        ..signal(TASK_GROUP, MEMBER, "@_user_1 帮忙看下")
    };
    let (claim, receipt) = ingest(&mut conn, true, &Policy::current(), NOW, &revoked).unwrap();
    assert_eq!(claim, Claim::Claimed);
    assert!(receipt.is_none());
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_intake", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);

    // 校验一侧：报具名问题码，并指出是哪个群；补拉侧的同一拒绝不重复报。
    let backfill = BackfillStatus {
        chat_errors: [(TASK_GROUP.to_owned(), INBOUND_DENIED.to_owned())].into(),
        ..Default::default()
    };
    let result = run(&config(&[]), &healthy(), &backfill);
    assert!(!result.ok);
    assert_eq!(
        result.problems,
        vec![named(
            ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED,
            Some(TASK_GROUP),
            None
        )]
    );
}

#[test]
fn no_selected_feishu_account_is_named_and_nothing_else_is_checked() {
    let mut unselected = feishu();
    unselected.account_id = "  ".into();
    let stopped = health(ConnectorLifecycleState::Stopped, None);
    let result = check(
        &unselected,
        &config(&[]),
        &stopped,
        &BackfillStatus::default(),
    );
    assert!(!result.ok);
    assert_eq!(
        result.problems,
        vec![named(ISSUE_INTAKE_FEISHU_NOT_MIGRATED, None, None)]
    );
    assert_eq!(result.identity, None);
}

#[test]
fn a_missing_disabled_or_switched_off_account_is_named() {
    let mut disabled = config(&[TASK_GROUP]);
    disabled.accounts[0].enabled = false;
    let switched_off = ChannelConfig {
        enabled: false,
        ..config(&[TASK_GROUP])
    };
    let mut slack = config(&[TASK_GROUP]);
    slack.accounts[0].provider = ConnectorProvider::Slack;
    for channel in [ChannelConfig::default(), disabled, switched_off, slack] {
        let result = run(&channel, &healthy(), &BackfillStatus::default());
        assert!(!result.ok);
        assert_eq!(
            result.problems,
            vec![named(
                ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE,
                Some(APP),
                None
            )]
        );
    }
}

#[test]
fn a_stopped_or_degraded_connector_is_named_with_its_error_code() {
    let channel = config(&[TASK_GROUP]);
    let stopped = run(
        &channel,
        &health(
            ConnectorLifecycleState::Backoff,
            Some("CHANNEL_CONNECTOR_EXITED"),
        ),
        &BackfillStatus::default(),
    );
    assert_eq!(
        stopped.problems,
        vec![named(
            ISSUE_INTAKE_CHANNEL_NOT_CONNECTED,
            None,
            Some("CHANNEL_CONNECTOR_EXITED")
        )]
    );
    let degraded = run(
        &channel,
        &health(ConnectorLifecycleState::Degraded, Some(BOT_INFO_FAILED)),
        &BackfillStatus::default(),
    );
    assert!(!degraded.ok);
    assert_eq!(
        degraded.problems,
        vec![named(
            ISSUE_INTAKE_CHANNEL_DEGRADED,
            None,
            Some(BOT_INFO_FAILED)
        )]
    );
}

#[test]
fn backfill_problems_are_named_per_group_and_the_scope_is_listed() {
    let mut s = feishu();
    s.chat_ids = vec![TASK_GROUP.into(), "oc_ops".into()];
    let backfill = BackfillStatus {
        scope_missing: true,
        chat_errors: [
            (TASK_GROUP.to_owned(), BACKFILL_BOT_NOT_IN_CHAT.to_owned()),
            ("oc_ops".to_owned(), BACKFILL_FAILED.to_owned()),
            ("oc_unticked".to_owned(), BACKFILL_FAILED.to_owned()),
        ]
        .into(),
        backoff_until: None,
    };
    let result = check(&s, &config(&[TASK_GROUP, "oc_ops"]), &healthy(), &backfill);
    assert!(!result.ok);
    assert_eq!(result.missing_scopes, vec![SCOPE_GROUP_MSG.to_owned()]);
    assert_eq!(
        result.problems,
        vec![
            named(ISSUE_INTAKE_BACKFILL_SCOPE_MISSING, None, None),
            named(
                ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT,
                Some(TASK_GROUP),
                Some(BACKFILL_BOT_NOT_IN_CHAT)
            ),
            named(
                ISSUE_INTAKE_BACKFILL_FAILED,
                Some("oc_ops"),
                Some(BACKFILL_FAILED)
            ),
        ],
        "没勾选的群不报"
    );
}

#[test]
fn per_group_problems_follow_the_ticked_order() {
    let ticked = ["oc_zeta", "oc_alpha", "oc_mid"];
    let mut s = feishu();
    s.chat_ids = ticked.iter().map(|chat| (*chat).into()).collect();
    let backfill = BackfillStatus {
        chat_errors: ticked
            .iter()
            .map(|chat| ((*chat).to_owned(), BACKFILL_FAILED.to_owned()))
            .collect(),
        ..Default::default()
    };
    let result = check(&s, &config(&ticked), &healthy(), &backfill);
    let targets: Vec<Option<&str>> = result
        .problems
        .iter()
        .map(|p| p.target.as_deref())
        .collect();
    assert_eq!(targets, ticked.map(Some));
}
