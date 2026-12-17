//! Q359：「本轮始终允许」按 `tool_name` 记账，不同安装类型之间不共享。
//!
//! 构造 `InstallDecisionInput` 用到 `external_session` 字段，依赖 6a3719b38（gate2-external）。

use super::decide::{
    decide, ApprovalReason, AutoAllowBasis, InstallDecision, InstallDecisionInput, InstallKind,
};
use super::turns::{TurnRecord, TurnSource};

const THREAD: &str = "thread-kind";
const TURN: &str = "turn-kind";
const KINDS: [InstallKind; 3] = [InstallKind::Skill, InstallKind::Cli, InstallKind::Mcp];

fn always_allowed(kinds: &[InstallKind]) -> TurnRecord {
    let mut record = TurnRecord::new(THREAD, TURN, TurnSource::Desktop);
    record.safety_enabled = Some(true);
    for kind in kinds {
        record
            .always_allow
            .insert((THREAD.to_owned(), kind.tool_name().to_owned()));
    }
    record
}

fn run(kind: InstallKind, record: &TurnRecord) -> InstallDecision {
    let codes: Vec<String> = Vec::new();
    decide(&InstallDecisionInput {
        kind,
        thread_id: Some(THREAD),
        turn_id: Some(TURN),
        approval_scope: Some(THREAD),
        host_risk_codes: &codes,
        turn: Some(record),
        external_session: false,
    })
}

fn assert_allowed(kind: InstallKind, record: &TurnRecord) {
    match run(kind, record) {
        InstallDecision::AutoAllow { basis, .. } => {
            assert_eq!(basis, AutoAllowBasis::AlwaysAllowTurn, "{kind:?}")
        }
        other => panic!("{kind:?}: expected auto allow, got {other:?}"),
    }
}

fn assert_requires(kind: InstallKind, record: &TurnRecord) {
    match run(kind, record) {
        InstallDecision::RequireApproval { reason } => {
            assert_eq!(reason, ApprovalReason::SafetyOn, "{kind:?}")
        }
        other => panic!("{kind:?}: expected approval, got {other:?}"),
    }
}

#[test]
fn tool_names_match_sidecar_wire_values() {
    assert_eq!(InstallKind::Skill.tool_name(), "skill_install");
    assert_eq!(InstallKind::Cli.tool_name(), "cli_install");
    assert_eq!(InstallKind::Mcp.tool_name(), "mcp_install");
}

#[test]
fn skill_always_allow_does_not_cover_cli_or_mcp() {
    let record = always_allowed(&[InstallKind::Skill]);
    assert_allowed(InstallKind::Skill, &record);
    assert_requires(InstallKind::Cli, &record);
    assert_requires(InstallKind::Mcp, &record);
}

#[test]
fn cli_always_allow_does_not_cover_mcp_or_skill() {
    let record = always_allowed(&[InstallKind::Cli]);
    assert_allowed(InstallKind::Cli, &record);
    assert_requires(InstallKind::Mcp, &record);
    assert_requires(InstallKind::Skill, &record);
}

#[test]
fn each_kind_is_only_allowed_by_its_own_mark() {
    for marked in KINDS {
        let record = always_allowed(&[marked]);
        for kind in KINDS {
            if kind == marked {
                assert_allowed(kind, &record);
            } else {
                assert_requires(kind, &record);
            }
        }
    }
}
