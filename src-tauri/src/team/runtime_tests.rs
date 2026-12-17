use super::codes::*;
use super::constants::TEAM_SCHEMA_VERSION;
use super::conversations::{bind_conversation, list_conversations, unbind_conversation};
use super::model::*;
use super::roles::save_role;
use super::runtime::resolve_turn;
use super::store::migrate;
use super::teams::{delete_team, save_team};
use rusqlite::Connection;

pub(super) fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    migrate(&mut conn).unwrap();
    conn
}

pub(super) fn add_role(conn: &Connection, name: &str, tools: &[&str]) -> String {
    let input = TeamRoleInput {
        id: None,
        name: name.into(),
        description: format!("{name}的描述"),
        capability: TeamCapability::Readonly,
        model: Some("model-a".into()),
        tools: tools.iter().map(|tool| tool.to_string()).collect(),
        role_prompt: format!("你是{name}"),
        appearance: TeamRoleAppearance {
            shape: "round".into(),
            color: "brand".into(),
            eyes: "dot".into(),
            mouth: "smile".into(),
        },
    };
    save_role(conn, input, 1).unwrap().id
}

/// 返回 `(团队, 负责人, 成员)`。
pub(super) fn add_team(conn: &mut Connection) -> (String, String, Vec<String>) {
    let lead = add_role(conn, "组长", &[]);
    let members = vec![
        add_role(conn, "研究员", &["web_search"]),
        add_role(conn, "读者", &["pdf_read", "text_file"]),
    ];
    let input = TeamInput {
        id: None,
        name: "调研组".into(),
        description: String::new(),
        lead_role_id: lead.clone(),
        member_role_ids: members.clone(),
        limits: TeamLimits {
            budget_tokens: 200_000,
        },
        allow_recruit: false,
    };
    (save_team(conn, input, 2).unwrap().id, lead, members)
}

#[test]
fn v1_db_upgrades_to_current_with_conversation_table() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '1');
         CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
         CREATE TABLE team (id TEXT PRIMARY KEY, max_capability TEXT NOT NULL);",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    let version: String = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, TEAM_SCHEMA_VERSION.to_string());
    assert!(list_conversations(&conn).unwrap().is_empty());
}

#[test]
fn bind_is_idempotent_and_refuses_other_team() {
    let mut conn = conn();
    let (team, _, _) = add_team(&mut conn);
    let first = bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let again = bind_conversation(&conn, "thread-1", &team, 20).unwrap();
    assert_eq!(first, again);
    let (other, _, _) = add_team(&mut conn);
    let err = bind_conversation(&conn, "thread-1", &other, 30).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_CONFLICT);
    let err = bind_conversation(&conn, "thread-2", "missing", 30).unwrap_err();
    assert_eq!(err.code, TEAM_NOT_FOUND);
    let err = bind_conversation(&conn, " ", &team, 30).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
}

#[test]
fn team_with_conversations_cannot_be_deleted() {
    let mut conn = conn();
    let (team, _, _) = add_team(&mut conn);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let err = delete_team(&conn, &team).unwrap_err();
    assert_eq!(err.code, TEAM_HAS_CONVERSATIONS);
    assert!(unbind_conversation(&conn, "thread-1").unwrap());
    assert!(!unbind_conversation(&conn, "thread-1").unwrap());
    assert!(delete_team(&conn, &team).unwrap());
}

#[test]
fn resolve_turn_reads_roles_from_store() {
    let mut conn = conn();
    let (team, lead, members) = add_team(&mut conn);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let turn = resolve_turn(&conn, "thread-1", &[]).unwrap();
    assert_eq!(turn.team_id, team);
    assert_eq!(turn.team_name, "调研组");
    assert_eq!(turn.budget_tokens, 200_000);
    assert_eq!(turn.lead.id, lead);
    assert_eq!(turn.lead.role_prompt, "你是组长");
    let ids: Vec<_> = turn
        .members
        .iter()
        .map(|member| member.id.clone())
        .collect();
    assert_eq!(ids, members);
    assert_eq!(turn.members[1].tools, ["pdf_read", "text_file"]);
    assert_eq!(turn.members[0].model.as_deref(), Some("model-a"));
    assert!(turn.direct_member_ids.is_empty());
}

#[test]
fn resolve_turn_checks_direct_members_and_binding() {
    let mut conn = conn();
    let (team, lead, members) = add_team(&mut conn);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let asked = [
        members[1].clone(),
        "  ".to_owned(),
        members[0].clone(),
        format!(" {} ", members[1]),
    ];
    let turn = resolve_turn(&conn, "thread-1", &asked).unwrap();
    assert_eq!(
        turn.direct_member_ids,
        [members[1].clone(), members[0].clone()]
    );
    let turn = resolve_turn(&conn, "thread-1", &["  ".to_owned()]).unwrap();
    assert!(turn.direct_member_ids.is_empty());
    let err = resolve_turn(&conn, "thread-1", &[members[0].clone(), lead]).unwrap_err();
    assert_eq!(err.code, TEAM_MEMBER_NOT_FOUND);
    let err = resolve_turn(&conn, "thread-2", &[]).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
}

#[test]
fn resolve_turn_drops_tools_outside_capability() {
    let mut conn = conn();
    let (team, _, members) = add_team(&mut conn);
    conn.execute(
        "UPDATE team_role SET tools_json = '[\"web_search\",\"terminal\"]' WHERE id = ?1",
        [&members[0]],
    )
    .unwrap();
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let turn = resolve_turn(&conn, "thread-1", &[]).unwrap();
    assert_eq!(turn.members[0].tools, ["web_search"]);
}
