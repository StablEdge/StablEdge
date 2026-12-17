use super::*;

const THREAD: &str = "thread-1";
const TURN: &str = "turn-1";
const RISK_RUNS_INSTALL_SCRIPTS: &str = "runs_install_scripts";

fn turn(source: TurnSource) -> TurnRecord {
    TurnRecord::new(THREAD, TURN, source)
}

fn desktop(safety: Option<bool>) -> TurnRecord {
    let mut record = turn(TurnSource::Desktop);
    record.safety_enabled = safety;
    record
}

fn unattended(profile: &str, allowed: &[&str]) -> TurnRecord {
    let mut record = turn(TurnSource::TaskNode);
    record.unattended = true;
    record.unattended_profile = Some(profile.to_string());
    record.allowed_tools = allowed.iter().map(|s| s.to_string()).collect();
    record
}

fn always_allow(mut record: TurnRecord) -> TurnRecord {
    record
        .always_allow
        .insert((THREAD.to_string(), "skill_install".to_string()));
    record
}

fn run(record: Option<&TurnRecord>, risks: &[&str]) -> InstallDecision {
    run_with_origin(record, risks, false)
}

fn run_external(record: Option<&TurnRecord>, risks: &[&str]) -> InstallDecision {
    run_with_origin(record, risks, true)
}

fn run_with_origin(
    record: Option<&TurnRecord>,
    risks: &[&str],
    external_session: bool,
) -> InstallDecision {
    let codes: Vec<String> = risks.iter().map(|s| s.to_string()).collect();
    decide(&InstallDecisionInput {
        kind: InstallKind::Skill,
        thread_id: Some(THREAD),
        turn_id: Some(TURN),
        approval_scope: Some(THREAD),
        host_risk_codes: &codes,
        turn: record,
        external_session,
    })
}

fn reason(decision: InstallDecision) -> ApprovalReason {
    match decision {
        InstallDecision::RequireApproval { reason } => reason,
        other => panic!("expected approval, got {other:?}"),
    }
}

fn basis(decision: InstallDecision) -> AutoAllowBasis {
    match decision {
        InstallDecision::AutoAllow { basis, .. } => basis,
        other => panic!("expected auto allow, got {other:?}"),
    }
}

#[test]
fn risk_constants_match_cli_cargo_contract() {
    assert_eq!(RISK_INSTALLS_PREREQUISITES, "installs_prerequisites");
    assert_eq!(RISK_NEEDS_ADMIN, "needs_admin");
}

#[test]
fn safety_off_allows() {
    let record = desktop(Some(false));
    assert_eq!(basis(run(Some(&record), &[])), AutoAllowBasis::SafetyOff);
}

#[test]
fn safety_on_requires_approval() {
    let record = desktop(Some(true));
    assert_eq!(reason(run(Some(&record), &[])), ApprovalReason::SafetyOn);
}

#[test]
fn unknown_safety_requires_approval() {
    let record = desktop(None);
    assert_eq!(
        reason(run(Some(&record), &[])),
        ApprovalReason::StateUnknown
    );
}

#[test]
fn missing_turn_requires_approval() {
    assert_eq!(reason(run(None, &[])), ApprovalReason::StateUnknown);
}

#[test]
fn mismatched_turn_or_thread_requires_approval() {
    let record = desktop(Some(false));
    let codes: Vec<String> = Vec::new();
    for (thread, turn_id) in [
        (THREAD, Some("turn-2")),
        (THREAD, None),
        ("thread-2", Some(TURN)),
    ] {
        let decision = decide(&InstallDecisionInput {
            kind: InstallKind::Skill,
            thread_id: Some(thread),
            turn_id,
            approval_scope: Some(THREAD),
            host_risk_codes: &codes,
            turn: Some(&record),
            external_session: false,
        });
        assert_eq!(reason(decision), ApprovalReason::TurnMismatch);
    }
}

#[test]
fn missing_thread_requires_approval_even_with_permissive_turn() {
    let record = desktop(Some(false));
    let codes: Vec<String> = Vec::new();
    let decision = decide(&InstallDecisionInput {
        kind: InstallKind::Skill,
        thread_id: None,
        turn_id: Some(TURN),
        approval_scope: Some(THREAD),
        host_risk_codes: &codes,
        turn: Some(&record),
        external_session: false,
    });
    assert_eq!(reason(decision), ApprovalReason::StateUnknown);
}

#[test]
fn always_allow_turn_allows_only_its_scope() {
    let record = always_allow(desktop(Some(true)));
    assert_eq!(
        basis(run(Some(&record), &[])),
        AutoAllowBasis::AlwaysAllowTurn
    );
    let codes: Vec<String> = Vec::new();
    let other_scope = decide(&InstallDecisionInput {
        kind: InstallKind::Skill,
        thread_id: Some(THREAD),
        turn_id: Some(TURN),
        approval_scope: Some("subagent-x"),
        host_risk_codes: &codes,
        turn: Some(&record),
        external_session: false,
    });
    assert_eq!(reason(other_scope), ApprovalReason::SafetyOn);
}

#[test]
fn unattended_full_allows() {
    let record = unattended(UNATTENDED_PROFILE_FULL, &[]);
    assert_eq!(
        basis(run(Some(&record), &[])),
        AutoAllowBasis::UnattendedFull
    );
}

#[test]
fn unattended_allowlist_allows() {
    let record = unattended("read-only", &["skill_install"]);
    assert_eq!(
        basis(run(Some(&record), &[])),
        AutoAllowBasis::UnattendedAllowlist
    );
}

#[test]
fn unattended_low_profile_requires_approval_even_if_safety_off() {
    let mut record = unattended("workspace-write", &["text_file"]);
    record.safety_enabled = Some(false);
    record.source = TurnSource::ChannelHeadless;
    assert_eq!(
        reason(run(Some(&record), &[])),
        ApprovalReason::ProfileInsufficient
    );
}

#[test]
fn forced_prerequisites_beats_every_exemption() {
    let exemptions = [
        desktop(Some(false)),
        always_allow(desktop(Some(true))),
        unattended(UNATTENDED_PROFILE_FULL, &[]),
        unattended("read-only", &["skill_install"]),
    ];
    for record in &exemptions {
        assert_eq!(
            reason(run(Some(record), &[RISK_INSTALLS_PREREQUISITES])),
            ApprovalReason::ForcedConfirmPrerequisites
        );
    }
}

#[test]
fn forced_admin_beats_every_exemption() {
    let exemptions = [
        desktop(Some(false)),
        always_allow(desktop(Some(true))),
        unattended(UNATTENDED_PROFILE_FULL, &[]),
        unattended("read-only", &["skill_install"]),
    ];
    for record in &exemptions {
        assert_eq!(
            reason(run(Some(record), &["info_code", RISK_NEEDS_ADMIN])),
            ApprovalReason::ForcedConfirmAdmin
        );
    }
}

#[test]
fn runs_install_scripts_is_not_forced() {
    let record = unattended(UNATTENDED_PROFILE_FULL, &[]);
    assert_eq!(
        basis(run(Some(&record), &[RISK_RUNS_INSTALL_SCRIPTS])),
        AutoAllowBasis::UnattendedFull
    );
    let off = desktop(Some(false));
    assert_eq!(
        basis(run(Some(&off), &[RISK_RUNS_INSTALL_SCRIPTS])),
        AutoAllowBasis::SafetyOff
    );
    let on = desktop(Some(true));
    assert_eq!(
        reason(run(Some(&on), &[RISK_RUNS_INSTALL_SCRIPTS])),
        ApprovalReason::SafetyOn
    );
}

#[test]
fn reason_and_basis_codes_are_stable() {
    assert_eq!(
        ApprovalReason::ForcedConfirmPrerequisites.as_str(),
        "forced_confirm_prerequisites"
    );
    assert_eq!(
        ApprovalReason::ForcedConfirmAdmin.as_str(),
        "forced_confirm_admin"
    );
    assert_eq!(ApprovalReason::StateUnknown.as_str(), "state_unknown");
    assert_eq!(ApprovalReason::ExternalSession.as_str(), "external_session");
    assert_eq!(
        AutoAllowBasis::UnattendedAllowlist.as_str(),
        "unattended_allowlist"
    );
    assert_eq!(TurnSource::ChannelHeadless.as_str(), "channel_headless");
}

#[test]
fn external_session_with_safety_off_requires_approval() {
    let record = desktop(Some(false));
    assert_eq!(
        reason(run_external(Some(&record), &[])),
        ApprovalReason::ExternalSession
    );
}

#[test]
fn external_session_with_unattended_full_requires_approval() {
    let full = unattended(UNATTENDED_PROFILE_FULL, &[]);
    assert_eq!(
        reason(run_external(Some(&full), &[])),
        ApprovalReason::ExternalSession
    );
    let allowlisted = unattended("read-only", &["skill_install"]);
    assert_eq!(
        reason(run_external(Some(&allowlisted), &[])),
        ApprovalReason::ExternalSession
    );
}

#[test]
fn external_session_with_always_allow_requires_approval() {
    let record = always_allow(desktop(Some(true)));
    assert_eq!(
        reason(run_external(Some(&record), &[])),
        ApprovalReason::ExternalSession
    );
}

#[test]
fn external_session_without_turn_requires_approval() {
    assert_eq!(
        reason(run_external(None, &[])),
        ApprovalReason::ExternalSession
    );
}

#[test]
fn forced_confirm_outranks_external_session() {
    let record = desktop(Some(false));
    assert_eq!(
        reason(run_external(Some(&record), &[RISK_INSTALLS_PREREQUISITES])),
        ApprovalReason::ForcedConfirmPrerequisites
    );
    assert_eq!(
        reason(run_external(Some(&record), &[RISK_NEEDS_ADMIN])),
        ApprovalReason::ForcedConfirmAdmin
    );
}
