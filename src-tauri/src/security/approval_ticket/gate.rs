//! 提交前的宿主核验：先过 [`decide`]，需要审批时一次性核销票据。
//!
//! 与传输层无关（网关路由只负责取预览风险码、把 [`GateRejection`] 映射成 HTTP 错误），
//! 便于 Skill / MCP / CLI 安装共用并直接单测。

use super::decide::{decide, InstallDecision, InstallDecisionInput, InstallKind};
use super::turns::TurnTable;
use super::{approval_scope, codes, TicketBinding, TicketRequest, TicketStore};
use std::path::Path;

/// sidecar 随提交带来的审批身份；只用来定位宿主状态和票据，本身不构成授权。
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct InstallClaim {
    #[serde(default)]
    pub approval_id: Option<String>,
    /// 本轮所属对话（子代理为父对话）。
    #[serde(default)]
    pub thread_id: Option<String>,
    /// sidecar 当前 turn（`assistant_turn_id`，缺省为 `stream_id`）。
    #[serde(default)]
    pub turn_id: Option<String>,
}

/// 被拒原因：`code` 是票据错误码，`reason` 是 [`decide`] 给出的需要审批的原因码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateRejection {
    pub code: &'static str,
    pub reason: &'static str,
}

pub struct CommitTarget<'a> {
    pub kind: InstallKind,
    pub preview_token: &'a str,
    pub binding: TicketBinding,
    /// 宿主预览时冻结的风险码。
    pub host_risk_codes: &'a [String],
}

/// 会话来源是否为外部任务会话（阻塞查库，异步调用方放进 `spawn_blocking`）。
///
/// 与审批卡来源标注、secret_env 跳过同一推导（`derive_for`）：只有明确 Free 才是 `false`；
/// 拿不到 `user_root` 一律按外部处理（fail closed）。
pub fn external_session_of(user_root: Option<&Path>, thread: Option<&str>) -> bool {
    user_root.is_none_or(|root| {
        crate::issues::exec_cap::external_session_blocking(root, non_blank(thread))
    })
}

/// 判定并（需要时）核销票据；放行时返回判定结果供调用方记审计。
/// `external_session` 由调用方用 [`external_session_of`] 推导；推导中断时传 `true`。
pub fn check_commit(
    claim: &InstallClaim,
    target: CommitTarget<'_>,
    external_session: bool,
    turns: &TurnTable,
    tickets: &TicketStore,
    now: i64,
) -> Result<InstallDecision, GateRejection> {
    let thread_id = non_blank(claim.thread_id.as_deref());
    let turn = thread_id.and_then(|thread| turns.get(thread));
    let scope = claim
        .approval_id
        .as_deref()
        .and_then(|id| approval_scope(id, target.kind).ok());
    let decision = decide(&InstallDecisionInput {
        kind: target.kind,
        thread_id,
        turn_id: claim.turn_id.as_deref(),
        approval_scope: scope.as_deref(),
        host_risk_codes: target.host_risk_codes,
        turn: turn.as_ref(),
        external_session,
    });
    let InstallDecision::RequireApproval { reason } = decision else {
        return Ok(decision);
    };
    let reject = |code: &'static str| {
        tracing::warn!(
            code,
            reason = reason.as_str(),
            kind = target.kind.tool_name(),
            thread_id,
            "agent install rejected by host approval gate"
        );
        GateRejection {
            code,
            reason: reason.as_str(),
        }
    };
    let (Some(approval_id), Some(thread_id)) = (non_blank(claim.approval_id.as_deref()), thread_id)
    else {
        return Err(reject(codes::SKILL_INSTALL_APPROVAL_MISSING));
    };
    tickets
        .consume(
            &TicketRequest {
                kind: target.kind,
                approval_id,
                thread_id,
                preview_token: target.preview_token,
                binding: target.binding,
            },
            now,
        )
        .map_err(reject)?;
    Ok(decision)
}

/// 请求里的空串 / 纯空白当作没带。
pub fn non_blank(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::super::decide::{ApprovalReason, RISK_NEEDS_ADMIN};
    use super::super::turns::{TurnRecord, TurnSource};
    use super::*;

    const NOW: i64 = 1_000;
    const THREAD: &str = "thread-1";
    const TURN: &str = "turn-1";
    const APPROVAL: &str = "thread-1:skill_install:call-1";
    const TOKEN: &str = "token-1";

    fn claim(approval: Option<&str>) -> InstallClaim {
        InstallClaim {
            approval_id: approval.map(str::to_owned),
            thread_id: Some(THREAD.to_owned()),
            turn_id: Some(TURN.to_owned()),
        }
    }

    fn binding() -> TicketBinding {
        TicketBinding::Candidate {
            id: "c1".into(),
            hash: "h1".into(),
        }
    }

    fn target(risks: &[String]) -> CommitTarget<'_> {
        CommitTarget {
            kind: InstallKind::Skill,
            preview_token: TOKEN,
            binding: binding(),
            host_risk_codes: risks,
        }
    }

    /// Free 会话（`external_session = false`）下的提交：原有用例的行为。
    fn commit(
        claim: &InstallClaim,
        risks: &[String],
        turns: &TurnTable,
        tickets: &TicketStore,
    ) -> Result<InstallDecision, GateRejection> {
        check_commit(claim, target(risks), false, turns, tickets, NOW)
    }

    fn approve(tickets: &TicketStore) {
        let request = TicketRequest {
            kind: InstallKind::Skill,
            approval_id: APPROVAL,
            thread_id: THREAD,
            preview_token: TOKEN,
            binding: binding(),
        };
        tickets.register(request, NOW).unwrap();
        tickets.resolve(APPROVAL, true, NOW).unwrap();
    }

    #[test]
    fn unattended_low_profile_rejection_carries_reason() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let mut record = TurnRecord::new(THREAD, TURN, TurnSource::ChannelHeadless);
        record.unattended = true;
        record.unattended_profile = Some("read-only".into());
        let _guard = turns.begin(record);
        let rejection = commit(&claim(Some(APPROVAL)), &[], &turns, &tickets).unwrap_err();
        assert_eq!(rejection.code, codes::SKILL_INSTALL_APPROVAL_MISSING);
        assert_eq!(
            rejection.reason,
            ApprovalReason::ProfileInsufficient.as_str()
        );
        assert_eq!(rejection.reason, "profile_insufficient");
    }

    #[test]
    fn safety_off_passes_without_ticket() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let mut record = TurnRecord::new(THREAD, TURN, TurnSource::Desktop);
        record.safety_enabled = Some(false);
        let _guard = turns.begin(record);
        let decision = commit(&claim(None), &[], &turns, &tickets).unwrap();
        assert!(matches!(decision, InstallDecision::AutoAllow { .. }));
    }

    #[test]
    fn unknown_turn_requires_ticket_and_consumes_once() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let missing = commit(&claim(None), &[], &turns, &tickets).unwrap_err();
        assert_eq!(missing.code, codes::SKILL_INSTALL_APPROVAL_MISSING);
        assert_eq!(missing.reason, "state_unknown");
        approve(&tickets);
        assert!(commit(&claim(Some(APPROVAL)), &[], &turns, &tickets).is_ok());
        let replay = commit(&claim(Some(APPROVAL)), &[], &turns, &tickets).unwrap_err();
        assert_eq!(replay.code, codes::SKILL_INSTALL_APPROVAL_REPLAYED);
    }

    #[test]
    fn forced_risk_needs_ticket_even_when_safety_off() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let mut record = TurnRecord::new(THREAD, TURN, TurnSource::Desktop);
        record.safety_enabled = Some(false);
        let _guard = turns.begin(record);
        let risks = vec![RISK_NEEDS_ADMIN.to_string()];
        let rejection = commit(&claim(None), &risks, &turns, &tickets).unwrap_err();
        assert_eq!(rejection.reason, "forced_confirm_admin");
        approve(&tickets);
        assert!(commit(&claim(Some(APPROVAL)), &risks, &turns, &tickets).is_ok());
    }

    /// 审批并登记了票据、本轮也放行，但提交没带 thread：一律 MISSING，不碰票据。
    fn assert_missing_thread(thread_id: Option<&str>) {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let mut record = TurnRecord::new(THREAD, TURN, TurnSource::Desktop);
        record.safety_enabled = Some(false);
        let _guard = turns.begin(record);
        approve(&tickets);
        let mut no_thread = claim(Some(APPROVAL));
        no_thread.thread_id = thread_id.map(str::to_owned);
        let rejection = commit(&no_thread, &[], &turns, &tickets).unwrap_err();
        assert_eq!(rejection.code, codes::SKILL_INSTALL_APPROVAL_MISSING);
        assert_eq!(rejection.reason, ApprovalReason::StateUnknown.as_str());
        assert!(commit(&claim(Some(APPROVAL)), &[], &turns, &tickets).is_ok());
    }

    #[test]
    fn none_thread_rejected_as_missing() {
        assert_missing_thread(None);
    }

    #[test]
    fn empty_or_blank_thread_rejected_as_missing() {
        assert_missing_thread(Some(""));
        assert_missing_thread(Some("   "));
    }

    #[test]
    fn denied_ticket_rejected_with_reason() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let request = TicketRequest {
            kind: InstallKind::Skill,
            approval_id: APPROVAL,
            thread_id: THREAD,
            preview_token: TOKEN,
            binding: binding(),
        };
        tickets.register(request, NOW).unwrap();
        tickets.resolve(APPROVAL, false, NOW).unwrap();
        let rejection = commit(&claim(Some(APPROVAL)), &[], &turns, &tickets).unwrap_err();
        assert_eq!(rejection.code, codes::SKILL_INSTALL_APPROVAL_DENIED);
    }

    /// 本轮安全确认关闭（免确认）的桌面轮次。
    fn safety_off_turn(turns: &TurnTable) -> super::super::turns::TurnGuard {
        let mut record = TurnRecord::new(THREAD, TURN, TurnSource::Desktop);
        record.safety_enabled = Some(false);
        turns.begin(record)
    }

    #[test]
    fn missing_user_root_derives_external_and_needs_ticket() {
        assert!(external_session_of(None, Some(THREAD)));
        assert!(external_session_of(None, None));
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let _guard = safety_off_turn(&turns);
        let external = external_session_of(None, Some(THREAD));
        let rejection =
            check_commit(&claim(None), target(&[]), external, &turns, &tickets, NOW).unwrap_err();
        assert_eq!(rejection.code, codes::SKILL_INSTALL_APPROVAL_MISSING);
        assert_eq!(rejection.reason, ApprovalReason::ExternalSession.as_str());
        assert_eq!(rejection.reason, "external_session");
        approve(&tickets);
        let approved = check_commit(
            &claim(Some(APPROVAL)),
            target(&[]),
            external,
            &turns,
            &tickets,
            NOW,
        );
        assert!(approved.is_ok());
    }

    #[test]
    fn external_session_with_forced_risk_keeps_forced_reason() {
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let _guard = safety_off_turn(&turns);
        let risks = vec![RISK_NEEDS_ADMIN.to_string()];
        let rejection =
            check_commit(&claim(None), target(&risks), true, &turns, &tickets, NOW).unwrap_err();
        assert_eq!(rejection.reason, "forced_confirm_admin");
    }

    #[test]
    fn no_issue_store_derives_free_and_keeps_auto_allow() {
        let root = tempfile::tempdir().unwrap();
        let external = external_session_of(Some(root.path()), Some(THREAD));
        assert!(!external);
        let (turns, tickets) = (TurnTable::default(), TicketStore::default());
        let _guard = safety_off_turn(&turns);
        let decision =
            check_commit(&claim(None), target(&[]), external, &turns, &tickets, NOW).unwrap();
        assert!(matches!(decision, InstallDecision::AutoAllow { .. }));
    }
}
