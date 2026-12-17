use super::codes::*;
use super::constants::*;
use super::model::*;
use super::policy::team_policy;
use super::roles::{delete_role, list_roles, save_role};
use super::store::{claim_preset_seed, migrate};
use super::teams::{delete_team, list_teams, save_team};
use rusqlite::Connection;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    migrate(&mut conn).unwrap();
    conn
}

fn look() -> TeamRoleAppearance {
    TeamRoleAppearance {
        shape: "round".into(),
        color: "brand".into(),
        eyes: "dot".into(),
        mouth: "smile".into(),
    }
}

fn role_input(name: &str, capability: TeamCapability) -> TeamRoleInput {
    TeamRoleInput {
        id: None,
        name: name.into(),
        description: String::new(),
        capability,
        model: None,
        tools: vec!["web_search".into()],
        role_prompt: "做事".into(),
        appearance: look(),
    }
}

fn add_role(conn: &Connection, name: &str, capability: TeamCapability) -> String {
    save_role(conn, role_input(name, capability), 1).unwrap().id
}

fn team_input(lead: &str, members: &[String]) -> TeamInput {
    TeamInput {
        id: None,
        name: "调研组".into(),
        description: String::new(),
        lead_role_id: lead.into(),
        member_role_ids: members.to_vec(),
        limits: TeamLimits {
            budget_tokens: 200_000,
        },
        allow_recruit: false,
    }
}

#[test]
fn migrate_is_idempotent_and_refuses_newer_db() {
    let mut conn = conn();
    migrate(&mut conn).unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [(TEAM_SCHEMA_VERSION + 1).to_string()],
    )
    .unwrap();
    assert!(migrate(&mut conn).is_err());
}

#[test]
fn preset_seed_is_claimed_once_and_only_for_an_empty_library() {
    let mut empty = conn();
    assert!(claim_preset_seed(&mut empty).unwrap());
    assert!(!claim_preset_seed(&mut empty).unwrap());
    delete_role(&empty, &add_role(&empty, "临时", TeamCapability::Readonly)).unwrap();
    assert!(!claim_preset_seed(&mut empty).unwrap());

    let mut used = conn();
    add_role(&used, "研究员", TeamCapability::Readonly);
    assert!(!claim_preset_seed(&mut used).unwrap());
    let state: String = used
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            [PRESET_SEED_KEY],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "skipped");
}

#[test]
fn v3_drops_team_capability_cap_and_keeps_teams() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '2');
         CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
         CREATE TABLE team (
             id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
             lead_role_id TEXT NOT NULL, budget_tokens INTEGER NOT NULL,
             max_capability TEXT NOT NULL, allow_recruit INTEGER NOT NULL,
             created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
         );
         CREATE TABLE team_member (team_id TEXT, role_id TEXT, position INTEGER);
         CREATE TABLE team_conversation (thread_id TEXT PRIMARY KEY, team_id TEXT, created_at INTEGER);
         INSERT INTO team VALUES ('t1', '旧团队', '', 'r1', 5000, 'readonly', 0, 1, 2);",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    let teams = list_teams(&conn).unwrap();
    assert_eq!(teams.len(), 1);
    assert_eq!(
        (teams[0].name.as_str(), teams[0].limits.budget_tokens),
        ("旧团队", 5000)
    );
    let has_cap: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('team') WHERE name = 'max_capability')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!has_cap);
}

#[test]
fn v4_rewrites_legacy_role_tool_ids() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '3');
         CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
         INSERT INTO team_role VALUES
             ('r1', '[\"text_file.read\",\"web_search\",\"text_file.search\",\"text_file.write\"]'),
             ('r2', '[\"terminal.execute\",\"pdf_read\"]');",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    let tools = |id: &str| -> String {
        conn.query_row(
            "SELECT tools_json FROM team_role WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(tools("r1"), r#"["text_file","web_search"]"#);
    assert_eq!(tools("r2"), r#"["terminal","pdf_read"]"#);
}

#[test]
fn v5_drops_memory_and_conversation_from_roles() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '4');
         CREATE TABLE team_role (id TEXT PRIMARY KEY, tools_json TEXT NOT NULL);
         INSERT INTO team_role VALUES
             ('r1', '[\"memory\",\"web_search\",\"conversation\"]');",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    let tools: String = conn
        .query_row(
            "SELECT tools_json FROM team_role WHERE id = 'r1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(tools, r#"["web_search"]"#);
}

#[test]
fn role_round_trip_trims_and_dedups_tools() {
    let conn = conn();
    let mut input = role_input("  研究员甲  ", TeamCapability::Readonly);
    input.tools = vec!["web_search".into(), "pdf_read".into(), "web_search".into()];
    input.model = Some("   ".into());
    let saved = save_role(&conn, input, 5).unwrap();
    assert_eq!(saved.name, "研究员甲");
    assert_eq!(saved.tools, vec!["web_search", "pdf_read"]);
    assert_eq!(saved.model, None);
    assert_eq!(list_roles(&conn).unwrap(), vec![saved.clone()]);

    let mut edit = role_input("研究员乙", TeamCapability::Readonly);
    edit.id = Some(saved.id.clone());
    let edited = save_role(&conn, edit, 9).unwrap();
    assert_eq!((edited.created_at, edited.updated_at), (5, 9));
}

#[test]
fn role_rejects_tools_beyond_capability_and_bad_text() {
    let conn = conn();
    let mut input = role_input("执行者", TeamCapability::Readonly);
    input.tools = vec!["terminal".into()];
    assert_eq!(
        save_role(&conn, input, 1).unwrap_err().code,
        TEAM_TOOL_NOT_ALLOWED
    );

    let mut input = role_input("执行者", TeamCapability::Operable);
    input.tools = vec!["terminal".into()];
    assert!(save_role(&conn, input, 1).is_ok());

    let blank = role_input("  ", TeamCapability::Readonly);
    assert_eq!(
        save_role(&conn, blank, 1).unwrap_err().code,
        TEAM_NAME_REQUIRED
    );
    let long = role_input(&"名".repeat(NAME_MAX_CHARS + 1), TeamCapability::Readonly);
    assert_eq!(
        save_role(&conn, long, 1).unwrap_err().code,
        TEAM_TEXT_TOO_LONG
    );

    let mut missing = role_input("查无此人", TeamCapability::Readonly);
    missing.id = Some("nope".into());
    assert_eq!(
        save_role(&conn, missing, 1).unwrap_err().code,
        TEAM_ROLE_NOT_FOUND
    );
}

#[test]
fn team_allows_twelve_people_including_lead() {
    let mut conn = conn();
    let lead = add_role(&conn, "负责人", TeamCapability::Readonly);
    let members: Vec<String> = (0..=TEAM_MAX_MEMBERS)
        .map(|i| add_role(&conn, &format!("成员{i}"), TeamCapability::Readonly))
        .collect();

    let full = save_team(
        &mut conn,
        team_input(&lead, &members[..TEAM_MAX_MEMBERS]),
        1,
    )
    .unwrap();
    assert_eq!(full.member_role_ids.len() + 1, TEAM_MAX_PEOPLE);
    assert_eq!(full.member_role_ids, members[..TEAM_MAX_MEMBERS].to_vec());

    let over = save_team(&mut conn, team_input(&lead, &members), 1).unwrap_err();
    assert_eq!(over.code, TEAM_TOO_LARGE);
    let empty = save_team(&mut conn, team_input(&lead, &[]), 1).unwrap_err();
    assert_eq!(empty.code, TEAM_TOO_SMALL);
}

#[test]
fn team_rejects_bad_membership() {
    let mut conn = conn();
    let lead = add_role(&conn, "负责人", TeamCapability::Readonly);
    let member = add_role(&conn, "成员", TeamCapability::Readonly);

    let with_lead = team_input(&lead, std::slice::from_ref(&lead));
    let code = save_team(&mut conn, with_lead, 1).unwrap_err().code;
    assert_eq!(code, TEAM_LEAD_IN_MEMBERS);
    let twice = team_input(&lead, &[member.clone(), member.clone()]);
    let code = save_team(&mut conn, twice, 1).unwrap_err().code;
    assert_eq!(code, TEAM_DUPLICATE_MEMBER);
    let ghost = team_input(&lead, &["ghost".into()]);
    let code = save_team(&mut conn, ghost, 1).unwrap_err().code;
    assert_eq!(code, TEAM_ROLE_NOT_FOUND);

    let mut cheap = team_input(&lead, &[member]);
    cheap.limits.budget_tokens = BUDGET_TOKENS_MIN - 1;
    let code = save_team(&mut conn, cheap, 1).unwrap_err().code;
    assert_eq!(code, TEAM_BUDGET_OUT_OF_RANGE);
    assert!(list_teams(&conn).unwrap().is_empty());
}

#[test]
fn team_budget_can_be_unlimited() {
    let mut conn = conn();
    let lead = add_role(&conn, "负责人", TeamCapability::Readonly);
    let member = add_role(&conn, "成员", TeamCapability::Readonly);
    let mut open = team_input(&lead, &[member]);
    open.limits.budget_tokens = BUDGET_TOKENS_UNLIMITED;
    let saved = save_team(&mut conn, open, 1).unwrap();
    assert_eq!(saved.limits.budget_tokens, BUDGET_TOKENS_UNLIMITED);
}

#[test]
fn role_in_use_cannot_be_deleted_but_can_change_capability() {
    let mut conn = conn();
    let lead = add_role(&conn, "负责人", TeamCapability::Readonly);
    let member = add_role(&conn, "成员", TeamCapability::Readonly);
    let doer = add_role(&conn, "执行者", TeamCapability::Operable);
    let team = save_team(&mut conn, team_input(&lead, &[member.clone(), doer]), 1).unwrap();

    let outcome = delete_role(&conn, &member).unwrap();
    assert!(!outcome.deleted);
    assert_eq!(outcome.blocking_teams, vec!["调研组"]);

    let mut upgrade = role_input("成员", TeamCapability::Operable);
    upgrade.id = Some(member.clone());
    let upgraded = save_role(&conn, upgrade, 2).unwrap();
    assert_eq!(upgraded.capability, TeamCapability::Operable);

    assert!(delete_team(&conn, &team.id).unwrap());
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM team_member", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
    assert!(delete_role(&conn, &member).unwrap().deleted);
}

#[test]
fn editing_team_replaces_members_in_order() {
    let mut conn = conn();
    let lead = add_role(&conn, "负责人", TeamCapability::Readonly);
    let a = add_role(&conn, "甲", TeamCapability::Readonly);
    let b = add_role(&conn, "乙", TeamCapability::Readonly);
    let team = save_team(&mut conn, team_input(&lead, std::slice::from_ref(&a)), 1).unwrap();

    let mut edit = team_input(&lead, &[b.clone(), a.clone()]);
    edit.id = Some(team.id.clone());
    edit.allow_recruit = true;
    let edited = save_team(&mut conn, edit, 3).unwrap();
    assert_eq!(edited.member_role_ids, vec![b, a]);
    assert!(edited.allow_recruit);
    assert_eq!((edited.created_at, edited.updated_at), (1, 3));
    assert_eq!(list_teams(&conn).unwrap(), vec![edited]);

    let mut missing = team_input(&lead, &[team.member_role_ids[0].clone()]);
    missing.id = Some("nope".into());
    assert_eq!(
        save_team(&mut conn, missing, 1).unwrap_err().code,
        TEAM_NOT_FOUND
    );
}

#[test]
fn policy_exposes_caps_and_capability_tools() {
    let policy = team_policy();
    assert_eq!(policy.max_people, 12);
    assert_eq!(policy.max_members, 11);
    let operable = policy
        .capability_tools
        .iter()
        .find(|entry| entry.capability == TeamCapability::Operable)
        .unwrap();
    assert!(operable.tools.iter().any(|tool| tool == "terminal"));
    assert!(operable.tools.iter().any(|tool| tool == "mcp"));
    let readonly = &policy.capability_tools[0];
    assert!(!readonly.tools.iter().any(|tool| tool == "terminal"));
    assert!(!readonly.tools.iter().any(|tool| tool == "mcp"));
    assert!(readonly.tools.iter().any(|tool| tool == "text_file"));
    for delegated in [
        "subagent_tool",
        "team_member",
        "ask_user",
        "todo_write",
        "plugin_workspace",
    ] {
        assert!(!operable.tools.iter().any(|tool| tool == delegated));
    }
}
