//! 外部来源接入后交给 Agent（Q175-D5 / Q179）的常量：哪些来源可以交、档位上限、授权依据、
//! 越档能否由本人批准的开关。

use super::types::IntakeSource;
use crate::issues::tier::Tier;

/// 本人点「接入」时可以交给 Agent 的外部来源。团队指派（`team`）不动，Agent 来源走
/// [`super::agent_accept`]，都不在这里。
pub const HANDOFF_SOURCES: &[IntakeSource] = &[
    IntakeSource::Github,
    IntakeSource::Feishu,
    IntakeSource::FeishuProject,
    IntakeSource::Colleague,
];

/// 外部来源交给 Agent 时授权的最高档：只做到本地，不能提交、推送、对外发送。
pub const EXTERNAL_HANDOFF_CAP: Tier = Tier::LocalEdit;

/// 外部来源交给 Agent 后被拦下的越档动作，本人能否逐次批准（Q179 分歧三先按「能」）。
/// 改成 `false` 时 [`super::external_accept::escalation_approvable`] 只许驳回。
pub const EXTERNAL_ESCALATION_APPROVABLE: bool = true;

/// 授权依据里的规则名：本人接入并交给 Agent（准入路径沿用 `BASIS_PATH_INTAKE`）。
pub const BASIS_RULE_USER_HANDOFF: &str = "intake_user_handoff";

/// 不能交给 Agent 时的提示（自动接入、团队指派、带 trigger_ref 的同事请求）。
pub const HANDOFF_DENIED_MESSAGE: &str = "这条待接受只能交给自己";
/// 外部来源交给 Agent 时验收人只能是本人。
pub const HANDOFF_REVIEWER_MESSAGE: &str = "外部来源的任务只能由本人验收";
/// 新开对话要由命令层先建好。
pub const HANDOFF_NEW_THREAD_MESSAGE: &str = "新开对话要由宿主先建好";
/// 校验对话 id 时的字段名。
pub const HANDOFF_NEW_THREAD_FIELD: &str = "新开的负责对话";
pub const HANDOFF_EXISTING_THREAD_FIELD: &str = "负责会话";
/// 越档批准被 [`EXTERNAL_ESCALATION_APPROVABLE`] 关掉时的提示。
pub const HANDOFF_ESCALATION_DENIED_MESSAGE: &str = "外部来源的任务不能批准越档动作，只能驳回";
