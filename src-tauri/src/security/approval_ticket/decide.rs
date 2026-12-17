//! Agent 发起安装（Skill，以后 MCP / CLI）是否需要用户审批的集中判定。
//!
//! 入参全部来自宿主：本轮状态取 [`super::turns::TurnTable`]（Tauri 发流入口登记），风险码取
//! 宿主预览时算出并冻结的票据。sidecar 自报的无人值守 / 安全开关一概不读。
//!
//! 判定顺序（先命中先返回）：
//! 1. 强制确认（Q375）：风险码含 [`RISK_INSTALLS_PREREQUISITES`] / [`RISK_NEEDS_ADMIN`] → 必须审批，
//!    下面三种免确认都不能放行；
//! 2. 外部任务会话（宿主推导的会话来源不是 Free，含已放开、查不清、推导失败）→ 必须审批，
//!    下面三种免确认都不能放行；
//! 3. 宿主读不到本轮、或请求的 turn 与宿主当前 turn 不一致 → 必须审批；
//! 4. 无人值守轮次只看权限档：`full` 或白名单列出本类工具 → 免确认，否则必须审批；
//! 5. 在场轮次：安全确认关闭 → 免确认；本轮点过「始终允许」→ 免确认；其余（含开关未知）必须审批。

use super::turns::{TurnRecord, TurnSource, UNATTENDED_PROFILE_FULL};

/// 安装会顺带装系统级前置依赖。取值与 cli-cargo `cli/install/constants.rs` 同名常量一致。
pub const RISK_INSTALLS_PREREQUISITES: &str = "installs_prerequisites";
/// 安装需要管理员权限。取值与 cli-cargo `cli/install/constants.rs` 同名常量一致。
pub const RISK_NEEDS_ADMIN: &str = "needs_admin";

/// 安装类型；`tool_name` 同时是审批编号的工具段与「始终允许」的类别键。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallKind {
    Skill,
    Cli,
    Mcp,
}

impl InstallKind {
    pub fn tool_name(self) -> &'static str {
        match self {
            Self::Skill => "skill_install",
            Self::Cli => "cli_install",
            Self::Mcp => "mcp_install",
        }
    }
}

/// 免确认依据（审计字段 `basis`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoAllowBasis {
    SafetyOff,
    AlwaysAllowTurn,
    UnattendedFull,
    UnattendedAllowlist,
}

impl AutoAllowBasis {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SafetyOff => "safety_off",
            Self::AlwaysAllowTurn => "always_allow_turn",
            Self::UnattendedFull => "unattended_full",
            Self::UnattendedAllowlist => "unattended_allowlist",
        }
    }
}

/// 需要审批的原因（审计字段 `reason`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalReason {
    ForcedConfirmPrerequisites,
    ForcedConfirmAdmin,
    StateUnknown,
    TurnMismatch,
    SafetyOn,
    ProfileInsufficient,
    ExternalSession,
}

impl ApprovalReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ForcedConfirmPrerequisites => "forced_confirm_prerequisites",
            Self::ForcedConfirmAdmin => "forced_confirm_admin",
            Self::StateUnknown => "state_unknown",
            Self::TurnMismatch => "turn_mismatch",
            Self::SafetyOn => "safety_on",
            Self::ProfileInsufficient => "profile_insufficient",
            Self::ExternalSession => "external_session",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallDecision {
    AutoAllow {
        basis: AutoAllowBasis,
        source: TurnSource,
    },
    RequireApproval {
        reason: ApprovalReason,
    },
}

/// 判定入参。`turn` 由调用方从宿主 turn 表按 `thread_id` 取出，不接受请求体里的状态。
pub struct InstallDecisionInput<'a> {
    pub kind: InstallKind,
    /// 本轮所属对话（子代理为父对话）；`None` 表示请求没带（空串、纯空白也算没带），一律需要审批。
    pub thread_id: Option<&'a str>,
    /// 请求声称的 turn；与宿主当前 turn 不一致或缺失时不免确认。
    pub turn_id: Option<&'a str>,
    /// 审批作用域（审批编号的对话段，子代理为子代理 namespace）；「始终允许」按它记账。
    pub approval_scope: Option<&'a str>,
    /// 宿主预览时算出并冻结的风险码。
    pub host_risk_codes: &'a [String],
    pub turn: Option<&'a TurnRecord>,
    /// 会话来源不是 Free（Capped / 已放开 / 查不清 / 推导失败）时为 true；为 true 时跳过全部免确认路径。
    pub external_session: bool,
}

/// 集中判定；每次调用记一条审计日志（`code` / `basis` / `reason` / `source`）。
pub fn decide(input: &InstallDecisionInput<'_>) -> InstallDecision {
    let decision = evaluate(input);
    let kind = input.kind.tool_name();
    match decision {
        InstallDecision::AutoAllow { basis, source } => tracing::info!(
            code = "INSTALL_DECISION_AUTO_ALLOW",
            kind,
            basis = basis.as_str(),
            source = source.as_str(),
            // `Option` 为 None 时 tracing 不记该字段，缺失就不出现，不写空串。
            thread_id = input.thread_id,
            "agent install auto-allowed by host state"
        ),
        InstallDecision::RequireApproval { reason } => tracing::info!(
            code = "INSTALL_DECISION_REQUIRE_APPROVAL",
            kind,
            reason = reason.as_str(),
            source = input.turn.map_or("none", |turn| turn.source.as_str()),
            thread_id = input.thread_id,
            "agent install requires user approval"
        ),
    }
    decision
}

fn require(reason: ApprovalReason) -> InstallDecision {
    InstallDecision::RequireApproval { reason }
}

fn evaluate(input: &InstallDecisionInput<'_>) -> InstallDecision {
    if let Some(reason) = forced_confirm(input.host_risk_codes) {
        return require(reason);
    }
    if input.external_session {
        return require(ApprovalReason::ExternalSession);
    }
    let (Some(thread_id), Some(turn)) = (input.thread_id, input.turn) else {
        return require(ApprovalReason::StateUnknown);
    };
    if turn.thread_id != thread_id || input.turn_id != Some(turn.turn_id.as_str()) {
        return require(ApprovalReason::TurnMismatch);
    }
    let allow = |basis| InstallDecision::AutoAllow {
        basis,
        source: turn.source,
    };
    let tool = input.kind.tool_name();
    if turn.unattended {
        if turn.unattended_profile.as_deref() == Some(UNATTENDED_PROFILE_FULL) {
            return allow(AutoAllowBasis::UnattendedFull);
        }
        if turn.allowed_tools.iter().any(|name| name == tool) {
            return allow(AutoAllowBasis::UnattendedAllowlist);
        }
        return require(ApprovalReason::ProfileInsufficient);
    }
    if turn.safety_enabled == Some(false) {
        return allow(AutoAllowBasis::SafetyOff);
    }
    let always = input.approval_scope.is_some_and(|scope| {
        turn.always_allow
            .contains(&(scope.to_owned(), tool.to_owned()))
    });
    if always {
        return allow(AutoAllowBasis::AlwaysAllowTurn);
    }
    match turn.safety_enabled {
        Some(true) => require(ApprovalReason::SafetyOn),
        _ => require(ApprovalReason::StateUnknown),
    }
}

/// Q375：这两类风险必须由在场用户逐次确认。`runs_install_scripts` 暂不在此列（见对接说明）。
fn forced_confirm(codes: &[String]) -> Option<ApprovalReason> {
    if codes.iter().any(|code| code == RISK_INSTALLS_PREREQUISITES) {
        return Some(ApprovalReason::ForcedConfirmPrerequisites);
    }
    if codes.iter().any(|code| code == RISK_NEEDS_ADMIN) {
        return Some(ApprovalReason::ForcedConfirmAdmin);
    }
    None
}

#[cfg(test)]
#[path = "decide_tests.rs"]
mod tests;
