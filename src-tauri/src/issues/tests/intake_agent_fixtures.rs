//! Agent 新建待办（Q98）测试的公共构造：`user.db` 里的对话、建议输入、新建与接入。

use super::fixtures::NOW;
use crate::issues::intake::agent;
use crate::issues::intake::agent_accept;
use crate::issues::intake::agent_types::{AgentTodoInput, IntakeAssignee};
use crate::issues::intake::types::IntakeAcceptInput;
use crate::issues::mandate::{Actor, Policy};
use crate::storage::db::open_user_db;
use rusqlite::Connection;
use tempfile::TempDir;

pub const ORIGIN: &str = "thread-origin";
pub const SUBAGENT: &str = "thread-subagent";
pub const PEER: &str = "thread-peer";
pub const PEER_2: &str = "thread-peer-2";
pub const OTHER_PROJECT: &str = "thread-other";
pub const NEW_THREAD: &str = "thread-new";
pub const WORKSPACE: &str = "ws-1";

/// `user.db`：来源对话与两个同项目对话在 ws-1，另一个在 ws-2，子代理隐藏。
pub fn user_db() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden, ws) in [
        (ORIGIN, 0, WORKSPACE),
        (PEER, 0, WORKSPACE),
        (PEER_2, 0, WORKSPACE),
        (OTHER_PROJECT, 0, "ws-2"),
        (SUBAGENT, 1, WORKSPACE),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1, '{}', 0, ?2, ?3)",
            rusqlite::params![id, hidden, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

pub fn todo(edit: impl FnOnce(&mut AgentTodoInput)) -> AgentTodoInput {
    let mut input = AgentTodoInput {
        title: "补登录页单测".into(),
        description: "登录失败分支没覆盖".into(),
        acceptance: "单测通过".into(),
        priority: Some(2),
        ..AgentTodoInput::default()
    };
    edit(&mut input);
    input
}

/// 建议派给同项目的 [`PEER`]。
pub fn suggest_peer(input: &mut AgentTodoInput) {
    input.assignee = Some(IntakeAssignee::ExistingThread);
    input.assignee_thread_id = Some(PEER.into());
}

pub fn chain(thread: &str) -> Vec<String> {
    vec![thread.to_owned()]
}

pub fn try_create(
    conn: &mut Connection,
    users: &Connection,
    input: &AgentTodoInput,
    now: i64,
) -> Result<String, &'static str> {
    agent::create(conn, users, &chain(ORIGIN), input, &Policy::current(), now)
        .map(|r| r.intake_id)
        .map_err(|e| e.code)
}

pub fn created(conn: &mut Connection, users: &Connection, input: AgentTodoInput) -> String {
    try_create(conn, users, &input, NOW).unwrap()
}

pub fn accept(
    conn: &mut Connection,
    id: &str,
    input: &IntakeAcceptInput,
    new_thread: Option<&str>,
) -> String {
    agent_accept::accept(conn, id, input, new_thread, &Policy::current(), NOW).unwrap()
}

/// 授权里的发起人：来源对话的 Agent。
pub fn agent_actor() -> Actor {
    Actor::SourcePerson(format!("agent/{ORIGIN}"))
}
