//! 「在等谁」的派生状态：纯函数，不读库、不落库。
//!
//! 自上而下命中第一条即返回，前四条是「需要我处理」，收件箱只列这四类：
//!
//! | # | 条件 | 状态 |
//! |---|------|------|
//! | 0 | 已结束 | `ended` |
//! | 1 | 有投递连续失败到上限 | `delivery_failed` |
//! | 2 | 执行者提了结构化问题、本人还没回答 | `awaiting_answer` |
//! | 3 | 已交付且验收人是本人，或有越档动作待批 | `awaiting_review` |
//! | 4 | 上报了 blocked / failed 之后没人回复，或执行中太久没有进展 | `stuck` |
//! | 5 | 已交付且验收人是 Agent | `awaiting_agent_review` |
//! | 6 | 排队（还有没送达的投递）/ 进行中 / 空闲 | `queued` / `running` / `idle` |
//!
//! 第 6 条里的「空闲」：本人点过「开始做」（Q322，`self_started`）时算进行中。

use super::constants::STALL_AFTER_MS;
use super::model::{Activity, AssigneeKind, IssueRecord, IssueStatus, Phase, ReviewerKind};

/// 推导需要的全部事实。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeriveInput {
    pub phase: Phase,
    pub activity: Activity,
    pub activity_at: i64,
    pub reply_at: Option<i64>,
    pub has_question: bool,
    pub has_escalation: bool,
    pub reviewer: ReviewerKind,
    pub accepted: bool,
    pub failed_delivery: bool,
    pub pending_delivery: bool,
    /// 负责人是同事（Q175-D6）：进展在对方机器上，本机看不到心跳，不按「太久没进展」判卡住。
    pub remote_assignee: bool,
    /// 本人开始做（Q322）：本人负责、没有执行会话、不是同事派给我的映射，且记了开始时间。
    /// 没有执行会话就没有心跳，和 `remote_assignee` 一样不按「太久没进展」判卡住。
    pub self_started: bool,
}

fn stuck(input: &DeriveInput, now: i64) -> bool {
    if input.remote_assignee || input.self_started {
        return false;
    }
    let replied_after = input
        .reply_at
        .is_some_and(|reply| reply >= input.activity_at);
    match input.activity {
        Activity::Blocked | Activity::Failed => !replied_after,
        Activity::Running => now.saturating_sub(input.activity_at) >= STALL_AFTER_MS,
        _ => false,
    }
}

pub fn derive_status(input: &DeriveInput, now: i64) -> IssueStatus {
    if input.phase == Phase::Ended {
        return IssueStatus::Ended;
    }
    let submitted = input.activity == Activity::Submitted && !input.accepted;
    if input.failed_delivery {
        IssueStatus::DeliveryFailed
    } else if input.has_question {
        IssueStatus::AwaitingAnswer
    } else if input.has_escalation || (submitted && input.reviewer == ReviewerKind::Human) {
        IssueStatus::AwaitingReview
    } else if stuck(input, now) {
        IssueStatus::Stuck
    } else if submitted {
        IssueStatus::AwaitingAgentReview
    } else if input.pending_delivery || input.activity == Activity::Queued {
        IssueStatus::Queued
    } else if input.activity == Activity::Idle && input.self_started {
        IssueStatus::Running
    } else if input.activity == Activity::Idle {
        IssueStatus::Idle
    } else {
        IssueStatus::Running
    }
}

impl IssueRecord {
    /// 恢复后写回的进展，口径同新建（`lifecycle::create`、`intake::agent_accept`）：
    /// 本人负责且没有负责对话的没有投递方，回到 Idle（「未开始」）；同事负责的没有本机会话，
    /// 也回到 Idle（Q175-D6）；其余排队等投递恢复说明。
    pub fn resumed_as(&self) -> Activity {
        let no_thread = self.assignee_thread_id.is_none();
        if self.assignee_kind == AssigneeKind::Colleague
            || (self.assignee_kind == AssigneeKind::SelfUser && no_thread)
        {
            Activity::Idle
        } else {
            Activity::Queued
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 10 * STALL_AFTER_MS;

    fn base() -> DeriveInput {
        DeriveInput {
            phase: Phase::Open,
            activity: Activity::Running,
            activity_at: NOW,
            reply_at: None,
            has_question: false,
            has_escalation: false,
            reviewer: ReviewerKind::Human,
            accepted: false,
            failed_delivery: false,
            pending_delivery: false,
            remote_assignee: false,
            self_started: false,
        }
    }

    fn with(edit: impl FnOnce(&mut DeriveInput)) -> IssueStatus {
        let mut input = base();
        edit(&mut input);
        derive_status(&input, NOW)
    }

    #[test]
    fn each_row_of_the_table() {
        assert_eq!(with(|i| i.phase = Phase::Ended), IssueStatus::Ended);
        assert_eq!(
            with(|i| i.failed_delivery = true),
            IssueStatus::DeliveryFailed
        );
        assert_eq!(with(|i| i.has_question = true), IssueStatus::AwaitingAnswer);
        assert_eq!(
            with(|i| i.has_escalation = true),
            IssueStatus::AwaitingReview
        );
        assert_eq!(
            with(|i| i.activity = Activity::Submitted),
            IssueStatus::AwaitingReview
        );
        assert_eq!(with(|i| i.activity = Activity::Blocked), IssueStatus::Stuck);
        assert_eq!(with(|i| i.activity = Activity::Failed), IssueStatus::Stuck);
        assert_eq!(
            with(|i| i.activity_at = NOW - STALL_AFTER_MS),
            IssueStatus::Stuck
        );
        assert_eq!(
            with(|i| {
                i.activity = Activity::Submitted;
                i.reviewer = ReviewerKind::Agent;
            }),
            IssueStatus::AwaitingAgentReview
        );
        assert_eq!(with(|i| i.pending_delivery = true), IssueStatus::Queued);
        assert_eq!(with(|i| i.activity = Activity::Queued), IssueStatus::Queued);
        assert_eq!(with(|i| i.activity = Activity::Idle), IssueStatus::Idle);
        assert_eq!(with(|_| {}), IssueStatus::Running);
    }

    #[test]
    fn earlier_rows_win_conflicts() {
        let everything = |i: &mut DeriveInput| {
            i.failed_delivery = true;
            i.has_question = true;
            i.has_escalation = true;
            i.activity = Activity::Blocked;
            i.pending_delivery = true;
        };
        assert_eq!(with(everything), IssueStatus::DeliveryFailed);
        assert_eq!(
            with(|i| {
                everything(i);
                i.failed_delivery = false;
            }),
            IssueStatus::AwaitingAnswer
        );
        assert_eq!(
            with(|i| {
                everything(i);
                i.failed_delivery = false;
                i.has_question = false;
            }),
            IssueStatus::AwaitingReview
        );
        assert_eq!(
            with(|i| {
                everything(i);
                i.failed_delivery = false;
                i.has_question = false;
                i.has_escalation = false;
            }),
            IssueStatus::Stuck
        );
        // Agent 验收中又有越档待批：本人审批优先。
        assert_eq!(
            with(|i| {
                i.activity = Activity::Submitted;
                i.reviewer = ReviewerKind::Agent;
                i.has_escalation = true;
            }),
            IssueStatus::AwaitingReview
        );
        // 已结束压过一切。
        assert_eq!(
            with(|i| {
                everything(i);
                i.phase = Phase::Ended;
            }),
            IssueStatus::Ended
        );
    }

    #[test]
    fn reply_after_block_clears_stuck() {
        assert_eq!(
            with(|i| {
                i.activity = Activity::Blocked;
                i.reply_at = Some(NOW);
            }),
            IssueStatus::Running
        );
        assert_eq!(
            with(|i| {
                i.activity = Activity::Blocked;
                i.reply_at = Some(NOW - 1);
            }),
            IssueStatus::Stuck
        );
        // 已经验收通过（等执行者合并）不再算交付待审。
        assert_eq!(
            with(|i| {
                i.activity = Activity::Submitted;
                i.accepted = true;
            }),
            IssueStatus::Running
        );
    }

    #[test]
    fn remote_assignee_is_never_stuck() {
        assert_eq!(
            with(|i| {
                i.remote_assignee = true;
                i.activity_at = NOW - STALL_AFTER_MS;
            }),
            IssueStatus::Running
        );
        assert_eq!(
            with(|i| {
                i.remote_assignee = true;
                i.activity = Activity::Submitted;
            }),
            IssueStatus::AwaitingReview
        );
    }

    /// Q322：本人负责、没有执行会话、已开始 → 进行中；没开始照旧空闲。
    #[test]
    fn self_started_idle_is_running() {
        let idle_started = |i: &mut DeriveInput| {
            i.activity = Activity::Idle;
            i.self_started = true;
        };
        assert_eq!(with(idle_started), IssueStatus::Running);
        assert_eq!(with(|i| i.activity = Activity::Idle), IssueStatus::Idle);
    }

    /// 执行者在跑时按原逻辑：排队仍是排队、进行中仍是进行中、交付仍等验收。
    #[test]
    fn self_started_does_not_override_executor_activity() {
        let started = |edit: fn(&mut DeriveInput)| {
            with(|i| {
                i.self_started = true;
                edit(i);
            })
        };
        assert_eq!(
            started(|i| i.activity = Activity::Queued),
            IssueStatus::Queued
        );
        assert_eq!(started(|i| i.pending_delivery = true), IssueStatus::Queued);
        assert_eq!(started(|_| {}), IssueStatus::Running);
        assert_eq!(
            started(|i| i.activity = Activity::Submitted),
            IssueStatus::AwaitingReview
        );
        assert_eq!(
            started(|i| i.has_question = true),
            IssueStatus::AwaitingAnswer
        );
    }

    #[test]
    fn self_started_never_beats_ended() {
        assert_eq!(
            with(|i| {
                i.activity = Activity::Idle;
                i.self_started = true;
                i.phase = Phase::Ended;
            }),
            IssueStatus::Ended
        );
    }

    /// 本人开始的任务没有心跳，不按太久没进展判卡住。
    #[test]
    fn self_started_is_never_stuck() {
        assert_eq!(
            with(|i| {
                i.self_started = true;
                i.activity_at = NOW - STALL_AFTER_MS;
            }),
            IssueStatus::Running
        );
        assert_eq!(
            with(|i| {
                i.self_started = true;
                i.activity = Activity::Idle;
                i.activity_at = NOW - STALL_AFTER_MS;
            }),
            IssueStatus::Running
        );
    }

    #[test]
    fn needs_me_is_exactly_rows_one_to_four() {
        let needs: Vec<IssueStatus> = IssueStatus::ALL
            .iter()
            .copied()
            .filter(|status| status.needs_me())
            .collect();
        assert_eq!(
            needs,
            vec![
                IssueStatus::DeliveryFailed,
                IssueStatus::AwaitingAnswer,
                IssueStatus::AwaitingReview,
                IssueStatus::Stuck,
            ]
        );
    }
}
