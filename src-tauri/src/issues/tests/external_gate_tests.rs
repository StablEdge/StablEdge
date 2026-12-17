//! 对外发消息守门（Q136-C9 P2）：peer / MCP / CI/CD 写操作按「对外发消息」档重校并转「等我审」；
//! 浏览器写动作在受约束会话里直接拒绝、不转审；判约束用 `gate_thread_id`，缺失时用 `thread_id`。

use super::fixtures::*;
use crate::cicd::agent::AgentRequest;
use crate::issues::binding::constraint;
use crate::issues::codes::{
    ISSUE_BROWSER_WRITE_DENIED, ISSUE_GATE_PARENT_MISSING, ISSUE_GATE_THREAD_UNKNOWN,
    ISSUE_MANDATE_DENIED,
};
use crate::issues::external_gate::{
    browser_verdict, cicd_target, code_of, deny_browser_write, detail, gate_thread, guard_channel,
    guard_cicd, guard_external, BrowserWriteAction, ExternalChannel, BROWSER_CLICK,
    BROWSER_FILL_GENERATED_PASSWORD, BROWSER_JS, BROWSER_LOGIN, BROWSER_NAVIGATE,
    BROWSER_PRESS_KEY, BROWSER_SCROLL, BROWSER_TYPE,
};
use crate::issues::model::IssueStatus;
use crate::issues::tier::Tier;
use crate::issues::{agent, rows, store};
use std::path::Path;

const PLAIN: &str = "thread-plain";
const GHOST: &str = "thread-ghost";
const CHILD: &str = "subagent-child";
/// sidecar 子代理的请求 thread：宿主没登记，严格归属链判不出来。
const UNREGISTERED_CHILD: &str = "subagent-x";
const TARGET: &str = "thread-peer";
const MCP_TOOL: &str = "mcp__files__write_file";

/// 任务库里有一条派给 [`AGENT`] 的 open 任务（档位由 `max` 给），`user.db` 里登记 AGENT 与 PLAIN。
fn constrained_root(max: Tier) -> (tempfile::TempDir, String) {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, max));
    let users = crate::storage::db::open_user_db(dir.path()).unwrap();
    for thread in [AGENT, PLAIN] {
        users
            .execute(
                "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
                [thread],
            )
            .unwrap();
    }
    (dir, issue.id)
}

fn assert_code(result: Result<(), String>, code: &str) {
    let message = result.expect_err("应被拒");
    assert!(
        message.starts_with(code),
        "错误码应为 {code}，实际：{message}"
    );
}

fn status(root: &Path, id: &str) -> (IssueStatus, Option<Tier>) {
    let conn = store::open(root).unwrap();
    let record = rows::get(&conn, id, NOW).unwrap().record;
    (record.status, record.escalation_tier)
}

fn run_request() -> AgentRequest {
    serde_json::from_value(serde_json::json!({"action": "run", "workflow_id": "ci.yml"})).unwrap()
}

fn read_requests() -> Vec<AgentRequest> {
    ["status", "workflows", "runs"]
        .into_iter()
        .map(|action| serde_json::from_value(serde_json::json!({ "action": action })).unwrap())
        .collect()
}

#[test]
fn browser_action_wire_values_match_routes() {
    let wire = [
        BROWSER_CLICK,
        BROWSER_TYPE,
        BROWSER_JS,
        BROWSER_LOGIN,
        BROWSER_FILL_GENERATED_PASSWORD,
        BROWSER_PRESS_KEY,
        BROWSER_NAVIGATE,
        BROWSER_SCROLL,
    ];
    assert_eq!(wire.len(), BrowserWriteAction::ALL.len());
    for (action, value) in BrowserWriteAction::ALL.into_iter().zip(wire) {
        assert_eq!(action.as_str(), value);
    }
}

#[test]
fn gate_thread_prefers_non_blank_gate_id() {
    assert_eq!(
        gate_thread(Some(PLAIN.into()), UNREGISTERED_CHILD).as_deref(),
        Some(PLAIN)
    );
    for blank in [None, Some(String::new()), Some("  ".into())] {
        assert_eq!(
            gate_thread(blank, UNREGISTERED_CHILD).as_deref(),
            Some(UNREGISTERED_CHILD)
        );
    }
    assert_eq!(gate_thread(None, " "), None);
}

#[tokio::test]
async fn commit_tier_denies_every_external_channel_and_escalates() {
    let channels = [
        ExternalChannel::PeerSend,
        ExternalChannel::PeerReply,
        ExternalChannel::PeerCreate,
        ExternalChannel::PeerCreateTarget,
        ExternalChannel::McpCall,
    ];
    for channel in channels {
        let (dir, id) = constrained_root(Tier::Commit);
        let root = dir.path().to_path_buf();
        let denied = guard_channel(root.clone(), Some(AGENT.into()), channel, TARGET)
            .await
            .expect_err("Commit 档不允许对外发消息");
        assert_eq!(denied.code, ISSUE_MANDATE_DENIED, "{}", denied.message);
        assert!(denied.message.starts_with(ISSUE_MANDATE_DENIED));
        assert_eq!(
            status(&root, &id),
            (IssueStatus::AwaitingReview, Some(Tier::ExternalMessage)),
            "{} 应转等我审",
            channel.as_str()
        );
    }
}

#[tokio::test]
async fn cicd_write_is_gated_but_reads_pass() {
    let (dir, id) = constrained_root(Tier::Commit);
    let root = dir.path().to_path_buf();
    for read in read_requests() {
        assert_eq!(cicd_target(&read), None);
        assert!(guard_cicd(root.clone(), AGENT, &read).await.is_ok());
    }
    let (state, escalation) = status(&root, &id);
    assert_ne!(state, IssueStatus::AwaitingReview, "只读查询不转审");
    assert_eq!(escalation, None);
    assert_code(
        guard_cicd(root.clone(), AGENT, &run_request()).await,
        ISSUE_MANDATE_DENIED,
    );
    assert_eq!(
        status(&root, &id),
        (IssueStatus::AwaitingReview, Some(Tier::ExternalMessage))
    );
}

#[tokio::test]
async fn external_tier_mandate_and_free_sessions_pass() {
    let (dir, _) = constrained_root(Tier::ExternalMessage);
    let root = dir.path().to_path_buf();
    let send = detail(ExternalChannel::PeerSend, TARGET);
    assert!(
        guard_external(root.clone(), Some(AGENT.into()), send.clone())
            .await
            .is_ok()
    );
    assert!(guard_cicd(root.clone(), AGENT, &run_request())
        .await
        .is_ok());

    let (dir, _) = constrained_root(Tier::Commit);
    let root = dir.path().to_path_buf();
    assert!(
        guard_external(root.clone(), Some(PLAIN.into()), send.clone())
            .await
            .is_ok()
    );
    assert!(guard_external(root, None, send).await.is_ok());
}

#[tokio::test]
async fn browser_write_denied_without_escalation() {
    let (dir, id) = constrained_root(Tier::ExternalMessage);
    let root = dir.path().to_path_buf();
    for action in BrowserWriteAction::ALL {
        let result = deny_browser_write(root.clone(), Some(AGENT.into()), action).await;
        let message = result.clone().unwrap_err();
        assert!(message.contains(action.as_str()), "{message}");
        assert_code(result, ISSUE_BROWSER_WRITE_DENIED);
        let plain = deny_browser_write(root.clone(), Some(PLAIN.into()), action).await;
        assert!(plain.is_ok());
        assert!(deny_browser_write(root.clone(), None, action).await.is_ok());
    }
    let (state, escalation) = status(&root, &id);
    assert_ne!(state, IssueStatus::AwaitingReview, "浏览器写动作不转审");
    assert_eq!(escalation, None);
}

#[test]
fn issue_actions_are_unaffected() {
    let (dir, id) = constrained_root(Tier::Commit);
    let conn = store::open(dir.path()).unwrap();
    let noted = agent::note(&conn, &mine(), &id, "进展", NOW).expect("任务自身动作不受守门影响");
    assert_eq!(noted.id, id);
}

#[test]
fn unclear_chain_fails_closed_with_gate_codes() {
    let (dir, _) = constrained_root(Tier::ExternalMessage);
    let root = dir.path();
    let mut lookup = parents(&[(CHILD, GHOST)]);
    lookup.1 = vec![GHOST.to_owned()];
    let action = BrowserWriteAction::Click;
    assert_code(
        browser_verdict(constraint(root, GHOST, &lookup), action),
        ISSUE_GATE_THREAD_UNKNOWN,
    );
    assert_code(
        browser_verdict(constraint(root, CHILD, &lookup), action),
        ISSUE_GATE_PARENT_MISSING,
    );
    let send = detail(ExternalChannel::PeerSend, TARGET);
    let policy = crate::issues::mandate::Policy::current();
    let tier = Tier::ExternalMessage;
    let result = crate::issues::gate::guard_with(root, CHILD, tier, &send, &policy, &lookup);
    assert_eq!(
        code_of(&result.clone().unwrap_err()),
        ISSUE_GATE_PARENT_MISSING
    );
    assert_code(result, ISSUE_GATE_PARENT_MISSING);
    // 子代理沿归属链继承父对话的任务约束。
    let inherited = parents(&[(CHILD, AGENT)]);
    assert_code(
        browser_verdict(constraint(root, CHILD, &inherited), action),
        ISSUE_BROWSER_WRITE_DENIED,
    );
}

#[tokio::test]
async fn unregistered_subagent_is_judged_by_gate_thread_id() {
    let (dir, _) = constrained_root(Tier::Commit);
    let root = dir.path().to_path_buf();
    let action = BrowserWriteAction::Type;
    // 普通父会话的只读子代理：带父会话的 gate_thread_id，写动作放行。
    let plain = gate_thread(Some(PLAIN.into()), UNREGISTERED_CHILD);
    assert!(deny_browser_write(root.clone(), plain.clone(), action)
        .await
        .is_ok());
    let mcp = ExternalChannel::McpCall;
    assert!(guard_channel(root.clone(), plain, mcp, MCP_TOOL)
        .await
        .is_ok());
    // 受约束父会话的子代理：带父会话的 gate_thread_id，被拒。
    let bound = gate_thread(Some(AGENT.into()), UNREGISTERED_CHILD);
    assert_code(
        deny_browser_write(root.clone(), bound.clone(), action).await,
        ISSUE_BROWSER_WRITE_DENIED,
    );
    let denied = guard_channel(root.clone(), bound, mcp, MCP_TOOL).await;
    assert_eq!(denied.unwrap_err().code, ISSUE_MANDATE_DENIED);
    // 没带 gate_thread_id：按未登记的 thread 判，查不清就拒，不放宽。
    let missing = gate_thread(None, UNREGISTERED_CHILD);
    assert_code(
        deny_browser_write(root.clone(), missing.clone(), action).await,
        ISSUE_GATE_THREAD_UNKNOWN,
    );
    let denied = guard_channel(root, missing, mcp, MCP_TOOL).await;
    assert_eq!(denied.unwrap_err().code, ISSUE_GATE_THREAD_UNKNOWN);
}

#[test]
fn code_of_reads_prefix_and_defaults_to_mandate_denied() {
    let message = format!("{ISSUE_GATE_THREAD_UNKNOWN}: 查不到");
    assert_eq!(code_of(&message), ISSUE_GATE_THREAD_UNKNOWN);
    assert_eq!(code_of("unexpected"), ISSUE_MANDATE_DENIED);
    let long = "x".repeat(1000);
    assert!(detail(ExternalChannel::McpCall, &long).chars().count() <= 400);
}
