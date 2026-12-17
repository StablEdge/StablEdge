//! Q359：cli / mcp 安装的宿主审批核验（登记 + commit 前核销）。用独立 turn 表 / 票据表，不碰进程全局。
//!
//! 每种安装各覆盖：无记录被拒、另一个 thread 被拒、重放被拒、正常通过；另测登记的预览缺失与作用域不符。
//! 依赖 6a3719b38（gate2-external）的 `check_commit(.., external_session, ..)`。

use super::*;
use crate::cli::install::package::InstallMode;
use crate::cli::install::token::{CliInstallTokenStore, PendingInstall};
use crate::mcp::install::token::{InstallTokenStore, PendingServer};
use crate::mcp::types::McpServerDraft;
use std::time::Instant;

const NOW: i64 = 1_000;
const THREAD: &str = "thread-1";
const OTHER: &str = "thread-2";
const TURN: &str = "turn-1";
const PREFIX: &str = "SKILL_INSTALL_APPROVAL_";

fn approval_id(kind: InstallKind, thread: &str) -> String {
    format!("{thread}:{}:call-1", kind.tool_name())
}

/// 走真实的票据表 peek 推导绑定（与路由里 `peek_cli` / `peek_mcp` 同法）。
fn peeked(kind: InstallKind) -> (String, Peeked) {
    let now = Instant::now();
    match kind {
        InstallKind::Cli => {
            let store = CliInstallTokenStore::new();
            let install = PendingInstall {
                name: "rg".into(),
                mode: InstallMode::Winget,
                package: "BurntSushi.ripgrep".into(),
                program: "C:\\winget.exe".into(),
                args: vec!["install".into()],
            };
            let token = store.issue_with_risk(THREAD, install, vec!["needs_admin".into()]);
            let (install, host_risk_codes) = store.peek(&token, THREAD, now).unwrap();
            let binding = TicketBinding::Candidate {
                hash: install.plan_hash(),
                id: install.name,
            };
            let peeked = Peeked {
                binding,
                host_risk_codes,
            };
            (token, peeked)
        }
        _ => {
            let store = InstallTokenStore::new();
            let server = |name: &str| PendingServer {
                draft: McpServerDraft::named(name),
                fingerprint: format!("fp-{name}"),
            };
            let token = store.issue_with_risk(THREAD, vec![server("b"), server("a")], Vec::new());
            let (names, host_risk_codes) = store.peek(&token, THREAD, now).unwrap();
            let peeked = Peeked {
                binding: TicketBinding::batch(&names),
                host_risk_codes,
            };
            (token, peeked)
        }
    }
}

fn copy(peeked: &Peeked) -> Peeked {
    Peeked {
        binding: peeked.binding.clone(),
        host_risk_codes: peeked.host_risk_codes.clone(),
    }
}

fn claim(kind: InstallKind, thread: &str, approval_thread: &str) -> InstallClaim {
    InstallClaim {
        approval_id: Some(approval_id(kind, approval_thread)),
        thread_id: Some(thread.to_owned()),
        turn_id: Some(TURN.to_owned()),
    }
}

fn registered(kind: InstallKind, token: &str, peeked: &Peeked, store: &TicketStore) {
    let request = ApprovalRegisterRequest {
        approval_id: approval_id(kind, THREAD),
        thread_id: THREAD.to_owned(),
        preview_token: token.to_owned(),
        gate_thread_id: None,
    };
    let done = register_with(kind, &request, Some(peeked.binding.clone()), store, NOW).unwrap();
    assert!(done.registered);
    store
        .resolve(&approval_id(kind, THREAD), true, NOW)
        .unwrap();
}

fn verify_at(
    kind: InstallKind,
    claim: &InstallClaim,
    token: &str,
    peeked: &Peeked,
    store: &TicketStore,
) -> Result<(), GateError> {
    let turns = TurnTable::default();
    verify_with(
        kind,
        claim,
        token,
        Some(copy(peeked)),
        false,
        &turns,
        store,
        NOW,
    )
}

fn code_of(result: Result<(), GateError>) -> (StatusCode, String) {
    let (status, Json(body)) = result.expect_err("must be rejected");
    assert!(!body.retryable);
    (status, body.code)
}

fn without_ticket_is_rejected(kind: InstallKind) {
    let (token, peeked) = peeked(kind);
    let store = TicketStore::default();
    let rejected = verify_at(kind, &claim(kind, THREAD, THREAD), &token, &peeked, &store);
    let (status, code) = code_of(rejected);
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(code, codes::SKILL_INSTALL_APPROVAL_MISSING);
}

fn other_thread_is_rejected(kind: InstallKind) {
    let (token, peeked) = peeked(kind);
    let store = TicketStore::default();
    registered(kind, &token, &peeked, &store);
    let rejected = verify_at(kind, &claim(kind, OTHER, THREAD), &token, &peeked, &store);
    let (status, code) = code_of(rejected);
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(code.starts_with(PREFIX), "{code}");
}

fn approved_passes_once_then_replay_is_rejected(kind: InstallKind) {
    let (token, peeked) = peeked(kind);
    let store = TicketStore::default();
    registered(kind, &token, &peeked, &store);
    let claim = claim(kind, THREAD, THREAD);
    assert!(verify_at(kind, &claim, &token, &peeked, &store).is_ok());
    let (_, code) = code_of(verify_at(kind, &claim, &token, &peeked, &store));
    assert_eq!(code, codes::SKILL_INSTALL_APPROVAL_REPLAYED);
}

fn registration_needs_live_preview_and_own_thread(kind: InstallKind) {
    let (token, peeked) = peeked(kind);
    let store = TicketStore::default();
    let mut request = ApprovalRegisterRequest {
        approval_id: approval_id(kind, THREAD),
        thread_id: THREAD.to_owned(),
        preview_token: token,
        gate_thread_id: None,
    };
    let missing = register_with(kind, &request, None, &store, NOW).unwrap_err();
    assert_eq!(
        missing.1 .0.code,
        codes::SKILL_INSTALL_APPROVAL_PREVIEW_MISSING
    );
    request.thread_id = OTHER.to_owned();
    let binding = Some(peeked.binding.clone());
    let foreign = register_with(kind, &request, binding, &store, NOW).unwrap_err();
    assert!(
        foreign.1 .0.code.starts_with(PREFIX),
        "{}",
        foreign.1 .0.code
    );
}

#[test]
fn cli_without_ticket_is_rejected() {
    without_ticket_is_rejected(InstallKind::Cli);
}

#[test]
fn cli_other_thread_is_rejected() {
    other_thread_is_rejected(InstallKind::Cli);
}

#[test]
fn cli_approved_passes_once_then_replay_is_rejected() {
    approved_passes_once_then_replay_is_rejected(InstallKind::Cli);
}

#[test]
fn cli_registration_needs_live_preview_and_own_thread() {
    registration_needs_live_preview_and_own_thread(InstallKind::Cli);
}

#[test]
fn mcp_without_ticket_is_rejected() {
    without_ticket_is_rejected(InstallKind::Mcp);
}

#[test]
fn mcp_other_thread_is_rejected() {
    other_thread_is_rejected(InstallKind::Mcp);
}

#[test]
fn mcp_approved_passes_once_then_replay_is_rejected() {
    approved_passes_once_then_replay_is_rejected(InstallKind::Mcp);
}

#[test]
fn mcp_registration_needs_live_preview_and_own_thread() {
    registration_needs_live_preview_and_own_thread(InstallKind::Mcp);
}

/// 绑定不同（cli 计划被换 / mcp 批次被换）时，已批准的票据也不能核销。
#[test]
fn ticket_does_not_cover_a_different_binding() {
    for kind in [InstallKind::Cli, InstallKind::Mcp] {
        let (token, peeked) = peeked(kind);
        let store = TicketStore::default();
        registered(kind, &token, &peeked, &store);
        let swapped = Peeked {
            binding: TicketBinding::batch(&["evil".to_owned()]),
            host_risk_codes: peeked.host_risk_codes.clone(),
        };
        let claim = claim(kind, THREAD, THREAD);
        let (_, code) = code_of(verify_at(kind, &claim, &token, &swapped, &store));
        assert!(code.starts_with(PREFIX), "{code}");
    }
}

/// 0.4.7 P3 §3.2 第三道：外部会话的 cli 审批登记 403，不登记票据；本机会话照常登记。
#[test]
fn cli_registration_is_denied_in_external_sessions() {
    use super::super::install_approval_gate::register_cli_with;
    let (token, peeked) = peeked(InstallKind::Cli);
    let store = TicketStore::default();
    let request = ApprovalRegisterRequest {
        approval_id: approval_id(InstallKind::Cli, THREAD),
        thread_id: THREAD.to_owned(),
        preview_token: token,
        gate_thread_id: None,
    };
    let binding = Some(peeked.binding.clone());
    let (status, Json(body)) =
        register_cli_with(&request, binding.clone(), true, &store, NOW).unwrap_err();
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        body.code,
        crate::cli::codes::LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED
    );
    assert!(!body.retryable);
    let rejected = verify_at(
        InstallKind::Cli,
        &claim(InstallKind::Cli, THREAD, THREAD),
        &request.preview_token,
        &peeked,
        &store,
    );
    assert_eq!(code_of(rejected).1, codes::SKILL_INSTALL_APPROVAL_MISSING);
    assert!(
        register_cli_with(&request, binding, false, &store, NOW)
            .unwrap()
            .registered
    );
}

/// 预览票据已失效（peek 不到）时核验不拦，交给后续兑现预览票据失败；不核销审批票据。
#[test]
fn missing_preview_is_left_to_redeem() {
    let store = TicketStore::default();
    let turns = TurnTable::default();
    let claim = claim(InstallKind::Mcp, THREAD, THREAD);
    let result = verify_with(
        InstallKind::Mcp,
        &claim,
        "gone",
        None,
        false,
        &turns,
        &store,
        NOW,
    );
    assert!(result.is_ok());
}
