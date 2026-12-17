//! Q359：外部任务会话放开执行后（exec_cap guard 对 `cli_install` 放行），宿主推导仍是外部会话，
//! cli 安装的三种免确认（本轮始终允许 / 安全确认关闭 / 无人值守 full、白名单）都不生效，
//! 没有用户批准的票据一律拒绝（reason = `external_session`）；本人会话同条件下照常免确认。
//!
//! 依赖 6a3719b38（gate2-external）的 `gate::external_session_of` 与 `check_commit(.., external_session, ..)`。

use super::exec_cap_tests::{assert_derived_cap, constrained_users, external_issue, release};
use super::fixtures::{db, AGENT};
use crate::issues::exec_cap::{self, ExecCap, ExecCategory, ExecOrigin};
use crate::security::approval_ticket::codes;
use crate::security::approval_ticket::decide::{
    ApprovalReason, AutoAllowBasis, InstallDecision, InstallKind,
};
use crate::security::approval_ticket::gate::{
    check_commit, external_session_of, CommitTarget, GateRejection, InstallClaim,
};
use crate::security::approval_ticket::turns::{
    TurnRecord, TurnSource, TurnTable, UNATTENDED_PROFILE_FULL,
};
use crate::security::approval_ticket::{TicketBinding, TicketRequest, TicketStore};
use std::path::Path;

const UNRELATED: &str = "thread-unrelated";
const TURN: &str = "turn-cli";
const TOKEN: &str = "cli-token";
const NOW: i64 = 1_000;

/// 三种（四条）免确认路径：(名称, 本轮状态, 预期免确认依据)。
fn auto_allow_turns(thread: &str) -> Vec<(&'static str, TurnRecord, AutoAllowBasis)> {
    let mut always = TurnRecord::new(thread, TURN, TurnSource::Desktop);
    always.safety_enabled = Some(true);
    always
        .always_allow
        .insert((thread.to_owned(), InstallKind::Cli.tool_name().to_owned()));

    let mut safety_off = TurnRecord::new(thread, TURN, TurnSource::Desktop);
    safety_off.safety_enabled = Some(false);

    let mut full = TurnRecord::new(thread, TURN, TurnSource::ChannelHeadless);
    full.unattended = true;
    full.unattended_profile = Some(UNATTENDED_PROFILE_FULL.to_owned());

    let mut allowlist = TurnRecord::new(thread, TURN, TurnSource::TaskNode);
    allowlist.unattended = true;
    allowlist.unattended_profile = Some("read-only".to_owned());
    allowlist.allowed_tools = vec![InstallKind::Cli.tool_name().to_owned()];

    vec![
        ("always_allow", always, AutoAllowBasis::AlwaysAllowTurn),
        ("safety_off", safety_off, AutoAllowBasis::SafetyOff),
        ("unattended_full", full, AutoAllowBasis::UnattendedFull),
        (
            "unattended_allowlist",
            allowlist,
            AutoAllowBasis::UnattendedAllowlist,
        ),
    ]
}

fn approval_id(thread: &str, call: &str) -> String {
    format!("{thread}:{}:{call}", InstallKind::Cli.tool_name())
}

fn claim(thread: &str, approval_id: &str) -> InstallClaim {
    InstallClaim {
        approval_id: Some(approval_id.to_owned()),
        thread_id: Some(thread.to_owned()),
        turn_id: Some(TURN.to_owned()),
    }
}

fn binding() -> TicketBinding {
    TicketBinding::Candidate {
        id: "ripgrep".into(),
        hash: "plan-hash".into(),
    }
}

fn target() -> CommitTarget<'static> {
    CommitTarget {
        kind: InstallKind::Cli,
        preview_token: TOKEN,
        binding: binding(),
        host_risk_codes: &[],
    }
}

/// 按宿主推导的会话来源提交一次 cli 安装（本轮状态登记在独立 turn 表里）。
fn commit(
    root: &Path,
    thread: &str,
    record: TurnRecord,
    approval_id: &str,
    tickets: &TicketStore,
) -> Result<InstallDecision, GateRejection> {
    let turns = TurnTable::default();
    let _guard = turns.begin(record);
    let external = external_session_of(Some(root), Some(thread));
    check_commit(
        &claim(thread, approval_id),
        target(),
        external,
        &turns,
        tickets,
        NOW,
    )
}

/// 外部任务会话已放开执行：exec_cap 放行 `cli_install`，但推导仍是外部会话。
/// 生产推导按 user.db 查归属链：先登记会话，再确认真实推导确为 local_edit（不是「查不清」）。
async fn released_external_root() -> tempfile::TempDir {
    let (dir, mut issues) = db();
    let (intake_id, issue_id) = external_issue(&mut issues);
    constrained_users(dir.path());
    assert_derived_cap(dir.path(), AGENT, ExecCap::NoExec);
    release(&issues, &intake_id, &issue_id);
    assert_derived_cap(dir.path(), AGENT, ExecCap::LocalEdit);
    let guard = exec_cap::guard(
        dir.path().to_path_buf(),
        Some(AGENT.to_owned()),
        ExecOrigin::Agent,
        ExecCategory::CliInstall,
    )
    .await;
    assert!(guard.is_ok(), "released: exec cap lets cli_install through");
    assert!(external_session_of(Some(dir.path()), Some(AGENT)));
    assert!(!external_session_of(Some(dir.path()), Some(UNRELATED)));
    dir
}

#[tokio::test]
async fn released_external_session_cli_install_skips_every_auto_allow() {
    let dir = released_external_root().await;
    for (name, record, _) in auto_allow_turns(AGENT) {
        let tickets = TicketStore::default();
        let id = approval_id(AGENT, name);
        let rejection = commit(dir.path(), AGENT, record, &id, &tickets).unwrap_err();
        assert_eq!(
            rejection.code,
            codes::SKILL_INSTALL_APPROVAL_MISSING,
            "{name}"
        );
        assert_eq!(
            rejection.reason,
            ApprovalReason::ExternalSession.as_str(),
            "{name}"
        );
        assert_eq!(rejection.reason, "external_session", "{name}");
    }
}

#[tokio::test]
async fn released_external_session_cli_install_rejects_pending_or_denied_ticket() {
    let dir = released_external_root().await;
    for (name, record, _) in auto_allow_turns(AGENT) {
        let tickets = TicketStore::default();
        let id = approval_id(AGENT, name);
        let request = TicketRequest {
            kind: InstallKind::Cli,
            approval_id: &id,
            thread_id: AGENT,
            preview_token: TOKEN,
            binding: binding(),
        };
        tickets.register(request, NOW).unwrap();
        let pending = commit(dir.path(), AGENT, record.clone(), &id, &tickets).unwrap_err();
        assert_eq!(
            pending.code,
            codes::SKILL_INSTALL_APPROVAL_PENDING,
            "{name}"
        );
        assert_eq!(pending.reason, "external_session", "{name}");
        tickets.resolve(&id, false, NOW).unwrap();
        let denied = commit(dir.path(), AGENT, record, &id, &tickets).unwrap_err();
        assert_eq!(denied.code, codes::SKILL_INSTALL_APPROVAL_DENIED, "{name}");
        assert_eq!(denied.reason, "external_session", "{name}");
    }
}

#[tokio::test]
async fn released_external_session_cli_install_passes_only_with_user_approval() {
    let dir = released_external_root().await;
    for (name, record, _) in auto_allow_turns(AGENT) {
        let tickets = TicketStore::default();
        let id = approval_id(AGENT, name);
        let request = TicketRequest {
            kind: InstallKind::Cli,
            approval_id: &id,
            thread_id: AGENT,
            preview_token: TOKEN,
            binding: binding(),
        };
        tickets.register(request, NOW).unwrap();
        tickets.resolve(&id, true, NOW).unwrap();
        let decision = commit(dir.path(), AGENT, record.clone(), &id, &tickets).unwrap();
        assert_eq!(
            decision,
            InstallDecision::RequireApproval {
                reason: ApprovalReason::ExternalSession
            },
            "{name}"
        );
        let replay = commit(dir.path(), AGENT, record, &id, &tickets).unwrap_err();
        assert_eq!(
            replay.code,
            codes::SKILL_INSTALL_APPROVAL_REPLAYED,
            "{name}"
        );
    }
}

/// 对照：同一库里本人会话（推导为 Free）同样的本轮状态照常免确认，不需要票据。
#[tokio::test]
async fn own_session_cli_install_keeps_auto_allow_as_control() {
    let dir = released_external_root().await;
    for (name, record, basis) in auto_allow_turns(UNRELATED) {
        let tickets = TicketStore::default();
        let id = approval_id(UNRELATED, name);
        let decision = commit(dir.path(), UNRELATED, record, &id, &tickets).unwrap();
        match decision {
            InstallDecision::AutoAllow { basis: got, .. } => assert_eq!(got, basis, "{name}"),
            other => panic!("{name}: own session must auto allow, got {other:?}"),
        }
    }
}
