//! 一轮里的「发回复」一步（[`super::poller::tick`] 调）：认领到期的回复、逐条发、结算。按来源怎么发在
//! `poller::send_one`（渠道、回写出口、拒绝通知）。

use super::constants::SIDE_EFFECTS_PER_TICK;
use super::poller::{send_one, store_err, PollEnv, TickReport};
use super::reply_queue::{self, Settlement};
use super::settings;
use super::types::SideEffectState;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_REPLY_FAILED};

/// 发到期的回复：先认领（落库），发完结算，每步都有回执。连续失败到上限标为 failed 的，
/// 以 [`ISSUE_INTAKE_REPLY_FAILED`] 记进这一轮的报告（之前的失败只记在队列行与回执上）。
/// 延后（[`Settlement::Defer`]）的不计进 `replied`：状态没变，不必广播。
pub async fn drain_replies(
    env: &PollEnv<'_>,
    now: i64,
    report: &mut TickReport,
) -> IssueResult<()> {
    let (claimed, s) = {
        let mut conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
        let s = settings::load(&conn)?;
        (
            reply_queue::claim_due(&mut conn, now, SIDE_EFFECTS_PER_TICK)?,
            s,
        )
    };
    for effect in claimed {
        let settlement = send_one(env, &s, &effect, now).await;
        let deferred = matches!(settlement, Settlement::Defer { .. });
        let failure = match &settlement {
            Settlement::Retry(error) | Settlement::Fatal(error) => error.clone(),
            Settlement::Sent | Settlement::Defer { .. } => String::new(),
        };
        let mut conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
        let sent = settlement == Settlement::Sent;
        let Some(state) = reply_queue::settle(&mut conn, &effect.claim_id, settlement, now)? else {
            continue;
        };
        if sent {
            if let Err(error) = super::writeback::record_sent(&conn, &effect.id, now) {
                report.errors.push(error.to_string());
            }
        }
        if deferred {
            continue;
        }
        report.issues.extend(effect.issue_id.clone());
        report.replied.push(effect.intake_id.clone());
        if state == SideEffectState::Failed {
            let error = IssueError::new(
                ISSUE_INTAKE_REPLY_FAILED,
                format!("回复来源失败：{failure}"),
            );
            report.errors.push(error.to_string());
        }
    }
    Ok(())
}
