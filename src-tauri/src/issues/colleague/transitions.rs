//! 派任务的状态迁移表（`docs/messaging/model.md` §5.1），纯函数。宿主在发给 UB 之前先按它拦一遍，
//! 免得明知会被 5638 / 5639 拒的请求发出去；最终以 UB 为准。

use super::constants::status::{
    ACCEPTED, APPROVED, CANCELLED, COMPLETED, DECLINED, PENDING, RETURNED, SUBMITTED, TERMINAL,
};

/// 谁在做这一步。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskActor {
    /// 派出方（请求发起人）。
    Assigner,
    /// 接收方（被指派的同事）。
    Assignee,
    /// UB 系统（成员或派出方离开团队时收回）。
    System,
}

/// 一步迁移要带的必填字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Required {
    Nothing,
    Reason,
    Summary,
}

/// (从, 到, 谁, 必填)。`cancelled` 派出方与系统都能做。
const TABLE: &[(&str, &str, TaskActor, Required)] = &[
    (PENDING, ACCEPTED, TaskActor::Assignee, Required::Nothing),
    (PENDING, DECLINED, TaskActor::Assignee, Required::Reason),
    (ACCEPTED, SUBMITTED, TaskActor::Assignee, Required::Summary),
    (RETURNED, SUBMITTED, TaskActor::Assignee, Required::Summary),
    (SUBMITTED, APPROVED, TaskActor::Assigner, Required::Nothing),
    (SUBMITTED, RETURNED, TaskActor::Assigner, Required::Reason),
    (PENDING, CANCELLED, TaskActor::Assigner, Required::Nothing),
    (ACCEPTED, CANCELLED, TaskActor::Assigner, Required::Nothing),
    (RETURNED, CANCELLED, TaskActor::Assigner, Required::Nothing),
    (SUBMITTED, CANCELLED, TaskActor::Assigner, Required::Nothing),
    (PENDING, CANCELLED, TaskActor::System, Required::Nothing),
    (ACCEPTED, CANCELLED, TaskActor::System, Required::Nothing),
    (RETURNED, CANCELLED, TaskActor::System, Required::Nothing),
    (SUBMITTED, CANCELLED, TaskActor::System, Required::Nothing),
];

/// 这一步允不允许；允许时返回必填字段。
pub fn check(from: &str, to: &str, actor: TaskActor) -> Option<Required> {
    TABLE
        .iter()
        .find(|(f, t, a, _)| *f == from && *t == to && *a == actor)
        .map(|(_, _, _, required)| *required)
}

pub fn is_terminal(status: &str) -> bool {
    TERMINAL.contains(&status)
}

/// 已完成（派出方不能再收回）。
pub fn is_completed(status: &str) -> bool {
    COMPLETED.contains(&status)
}

/// 还在途（派出方要改派、收回前得先取消它）。
pub fn in_flight(status: &str) -> bool {
    !is_terminal(status)
}

/// 催一下：只有派出方、只在 `pending` 下。
pub fn may_nudge(status: &str, actor: TaskActor) -> bool {
    actor == TaskActor::Assigner && status == PENDING
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_follows_model_doc() {
        assert_eq!(
            check(PENDING, ACCEPTED, TaskActor::Assignee),
            Some(Required::Nothing)
        );
        assert_eq!(
            check(PENDING, DECLINED, TaskActor::Assignee),
            Some(Required::Reason)
        );
        assert_eq!(
            check(RETURNED, SUBMITTED, TaskActor::Assignee),
            Some(Required::Summary)
        );
        assert_eq!(
            check(SUBMITTED, RETURNED, TaskActor::Assigner),
            Some(Required::Reason)
        );
        assert!(check(SUBMITTED, CANCELLED, TaskActor::System).is_some());
    }

    #[test]
    fn wrong_actor_or_terminal_is_rejected() {
        assert_eq!(check(PENDING, ACCEPTED, TaskActor::Assigner), None);
        assert_eq!(check(SUBMITTED, APPROVED, TaskActor::Assignee), None);
        assert_eq!(check(PENDING, SUBMITTED, TaskActor::Assignee), None);
        for terminal in TERMINAL {
            assert!(is_terminal(terminal));
            assert_eq!(check(terminal, CANCELLED, TaskActor::Assigner), None);
        }
        assert!(in_flight(PENDING) && in_flight(SUBMITTED));
    }

    #[test]
    fn nudge_only_by_assigner_while_pending() {
        assert!(may_nudge(PENDING, TaskActor::Assigner));
        assert!(!may_nudge(ACCEPTED, TaskActor::Assigner));
        assert!(!may_nudge(PENDING, TaskActor::Assignee));
    }
}
