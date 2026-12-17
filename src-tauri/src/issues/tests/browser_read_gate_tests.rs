//! 浏览器读动作带 `gate_thread_id`（Q315）后仍守住 Q136-C9 的原意：只读子代理的读动作不会被写闸门拒。
//!
//! - 宿主读动作 handler 只过执行封顶（`exec_guard` → `exec_cap::guard(Browser)`），不调写闸门
//!   （`write_guard` → `external_gate::deny_browser_write`）：源码扫描锁住；
//! - 受任务约束（非外部）父会话的只读子代理带父会话 `gate_thread_id`：执行封顶放行（写闸门若被调用会拒，
//!   这里同时断言这一点，说明不调用写闸门是关键）；
//! - 外部任务会话带 `gate_thread_id`：执行封顶以 `ISSUE_EXEC_CAP_DENIED` 拒绝；
//! - 外部任务会话（含已放开、查不清）读用户标签：`BROWSER_USER_TAB_EXTERNAL_DENIED`（Q396）。

use super::exec_cap_tests::{external_issue, release};
use super::fixtures::{create_with, db, tier, AGENT};
use crate::agent_browser::user_tab::codes::BROWSER_USER_TAB_EXTERNAL_DENIED;
use crate::agent_browser::user_tab::target::{deny_external_user_tab, user_read_target};
use crate::agent_browser::AgentBrowserError;
use crate::issues::codes::{ISSUE_BROWSER_WRITE_DENIED, ISSUE_EXEC_CAP_DENIED};
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
use crate::issues::external_gate::{deny_browser_write, gate_thread, BrowserWriteAction};
use crate::issues::tier::Tier;
use std::path::Path;

const BROWSER: &str = include_str!("../../security/server/routes/browser_tool.rs");
const EXEC_GATE: &str = include_str!("../../security/server/routes/browser_tool/exec_gate.rs");
const USER_WRITE: &str = include_str!("../../security/server/routes/browser_tool/user_write.rs");
const USER_TARGET: &str = include_str!("../../agent_browser/user_tab/target.rs");
const READ_GATE: &str = include_str!("../../security/server/routes/browser_tool/read_gate.rs");
/// 本人会话：`user.db` 里的根会话，不在外部任务的归属链上。
const OWN: &str = "thread-own";
/// sidecar 只读子代理的浏览器隔离键：宿主没登记。
const READONLY_SUBAGENT: &str = "subagent-worker-1";
/// sidecar 现在给 `gate_thread_id` 的读动作 handler。
const READ_HANDLERS: &[&str] = &[
    "browser_tool_open",
    "browser_tool_navigate",
    "browser_tool_get_text",
    "browser_tool_screenshot",
    "browser_tool_tabs",
    "browser_tool_switch_tab",
    "browser_tool_close_tab",
    "browser_tool_close",
];

fn handler_body<'a>(source: &'a str, name: &str) -> &'a str {
    let needle = format!("fn {name}(");
    let start = source
        .find(&needle)
        .unwrap_or_else(|| panic!("handler `{name}` not found"));
    let end = source[start..]
        .find("\n}\n")
        .map_or(source.len(), |e| e + start);
    &source[start..end]
}

fn register_threads(root: &Path) {
    let users = crate::storage::db::open_user_db(root).unwrap();
    for thread in [AGENT, OWN] {
        users
            .execute(
                "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
                [thread],
            )
            .unwrap();
    }
}

async fn read_gate(root: &Path) -> Result<(), exec_cap::ExecCapDenied> {
    let thread = gate_thread(Some(AGENT.into()), READONLY_SUBAGENT);
    exec_cap::guard(
        root.to_path_buf(),
        thread,
        ExecOrigin::Agent,
        ExecCategory::Browser,
    )
    .await
}

#[test]
fn read_handlers_only_pass_the_exec_cap_not_the_write_gate() {
    for handler in READ_HANDLERS {
        let body = handler_body(BROWSER, handler);
        assert!(body.contains("exec_guard("), "`{handler}` 应过执行封顶");
        assert!(
            !body.contains("write_guard("),
            "`{handler}` 是读动作，不能过写闸门"
        );
    }
    let gate = handler_body(EXEC_GATE, "guard");
    assert!(gate.contains("exec_cap::guard"));
    assert!(!gate.contains("deny_browser_write"));
}

/// 导航用户标签（`navigate` 的 `target="user"`）是写动作：handler 只委托给 `user_write::navigate_user`，
/// 后者必须先过写闸门（`WriteAction::Navigate`）。agent 自己浏览器的导航仍只过执行封顶（见上一条）。
#[test]
fn navigating_the_user_tab_passes_the_write_gate() {
    let handler = handler_body(BROWSER, "browser_tool_navigate");
    assert!(handler.contains("user_write::navigate_user("));
    let body = handler_body(USER_WRITE, "navigate_user");
    assert!(body.contains("write_guard("), "导航用户标签必须过写闸门");
    assert!(body.contains("WriteAction::Navigate"));
}

/// 受任务约束（非外部）父会话的只读子代理：读动作带父会话 gate_thread_id，执行封顶放行。
#[tokio::test]
async fn readonly_subagent_read_with_gate_thread_is_not_denied() {
    let (dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::Commit));
    register_threads(dir.path());
    assert!(read_gate(dir.path()).await.is_ok());
    // 对照：同一个 gate_thread_id 若进了写闸门就会被拒——所以读动作不进写闸门是关键。
    let thread = gate_thread(Some(AGENT.into()), READONLY_SUBAGENT);
    let write =
        deny_browser_write(dir.path().to_path_buf(), thread, BrowserWriteAction::Click).await;
    assert!(write.unwrap_err().starts_with(ISSUE_BROWSER_WRITE_DENIED));
}

/// 外部任务会话：读动作带 gate_thread_id，执行封顶拒绝。
#[tokio::test]
async fn external_session_read_with_gate_thread_is_capped() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    register_threads(dir.path());
    let denied = read_gate(dir.path()).await.unwrap_err();
    assert_eq!(denied.code, ISSUE_EXEC_CAP_DENIED);
}

// ---- Q396：外部任务会话不能读用户标签 ----

enum Origin {
    /// 外部任务已绑定到 [`AGENT`]，没放开（`no_exec`）。
    Bound,
    /// 本人已放开（`local_edit`）：执行封顶放行，只能靠这道判定拦。
    Released,
    /// 任务库坏了，查不清。
    Unclear,
}

const ORIGINS: [Origin; 3] = [Origin::Bound, Origin::Released, Origin::Unclear];

fn world(origin: &Origin) -> tempfile::TempDir {
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    if matches!(origin, Origin::Released) {
        release(&conn, &intake_id, &issue_id);
    }
    drop(conn);
    register_threads(dir.path());
    if matches!(origin, Origin::Unclear) {
        std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    }
    dir
}

fn assert_external_denied(result: Result<bool, AgentBrowserError>) {
    let err = result.unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Unsupported(m)
            if m.starts_with(&format!("{BROWSER_USER_TAB_EXTERNAL_DENIED}: ")) && m.contains("target=agent")),
        "{err}"
    );
}

/// 外部会话（绑定 / 已放开 / 查不清）显式 `target="user"` 读 text / screenshot：拒绝，不降级。
#[tokio::test]
async fn external_session_reading_the_user_tab_is_denied() {
    for origin in &ORIGINS {
        let dir = world(origin);
        let thread = gate_thread(None, AGENT);
        assert_external_denied(user_read_target(dir.path().into(), thread, true, false).await);
    }
}

/// 后台浏览器停用、读被强制改走用户标签：外部会话同样拒绝（含只读子代理带父会话 gate_thread_id）。
#[tokio::test]
async fn forced_user_read_is_denied_for_external_sessions() {
    for origin in &ORIGINS {
        let dir = world(origin);
        let thread = gate_thread(Some(AGENT.into()), READONLY_SUBAGENT);
        assert_external_denied(user_read_target(dir.path().into(), thread, false, true).await);
    }
}

/// 本人会话读用户标签不受影响；不落到用户页面时不查。没有 thread / user_root 按外部。
#[tokio::test]
async fn own_session_reads_the_user_tab_and_missing_inputs_fail_closed() {
    let dir = world(&Origin::Bound);
    let root = dir.path().to_path_buf();
    for (asked, disabled) in [(true, false), (false, true)] {
        let own = user_read_target(root.clone(), gate_thread(None, OWN), asked, disabled).await;
        assert!(own.unwrap());
    }
    let agent = user_read_target(root.clone(), gate_thread(None, AGENT), false, false).await;
    assert!(!agent.unwrap(), "读 agent 浏览器不过这道判定");
    assert_external_denied(
        user_read_target(root.clone(), gate_thread(None, "  "), true, false).await,
    );
    assert!(
        deny_external_user_tab(Default::default(), gate_thread(None, OWN))
            .await
            .is_err()
    );
}

/// 读 handler 只要落到用户页面就经 `effective_read_target` → `user_read_target` → `deny_external_user_tab`；
/// 用户标签写动作的 `user_write` 也共用同一个判定。
#[test]
fn user_tab_reads_and_writes_pass_the_external_session_gate() {
    for handler in ["browser_tool_get_text", "browser_tool_screenshot"] {
        let body = handler_body(BROWSER, handler);
        assert!(
            body.contains("effective_read_target(&state, &req, req.target).await?"),
            "{handler}"
        );
        assert!(
            !body.contains("req.target == ReadTarget::User"),
            "{handler} 绕过了读目标解析"
        );
    }
    let resolve = handler_body(READ_GATE, "effective_read_target");
    assert!(resolve.contains("user_read_target("));
    assert!(handler_body(USER_TARGET, "user_read_target").contains("deny_external_user_tab("));
    assert!(handler_body(USER_WRITE, "user_write").contains("deny_external_user_tab("));
}
