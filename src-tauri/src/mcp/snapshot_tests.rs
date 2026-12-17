use super::*;
use serde_json::json;

fn conn() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
    conn
}

fn tool(name: &str, description: &str) -> ToolDef {
    ToolDef {
        name: name.into(),
        title: None,
        description: Some(description.into()),
        input_schema: json!({"type": "object"}),
        output_schema: None,
        annotations: json!({}),
        meta: None,
    }
}

fn state(conn: &Connection, name: &str) -> McpToolState {
    list(conn, "s")
        .unwrap()
        .into_iter()
        .find(|row| row.tool.name == name)
        .unwrap()
        .state
}

#[test]
fn empty_first_listing_is_not_initial() {
    let mut conn = conn();
    let first = sync(&mut conn, "s", &[], false, 1).unwrap();
    assert!(first.is_empty());
    assert!(!first.initial);
}

#[test]
fn first_sync_accepts_everything_then_detects_changes() {
    let mut conn = conn();
    let first = sync(&mut conn, "s", &[tool("a", "x"), tool("b", "y")], false, 1).unwrap();
    assert!(first.is_empty());
    assert!(
        first.initial,
        "first non-empty listing must still be announced"
    );
    assert_eq!(state(&conn, "a"), McpToolState::Accepted);

    let second = sync(
        &mut conn,
        "s",
        &[tool("a", "changed"), tool("c", "z")],
        false,
        2,
    )
    .unwrap();
    assert!(!second.initial);
    assert_eq!(second.changed, vec!["a"]);
    assert_eq!(second.new, vec!["c"]);
    assert_eq!(second.removed, vec!["b"]);
    assert_eq!(state(&conn, "a"), McpToolState::Changed);
    assert_eq!(state(&conn, "c"), McpToolState::New);
    assert_eq!(state(&conn, "b"), McpToolState::Removed);

    let rows = list(&conn, "s").unwrap();
    let changed = rows.iter().find(|r| r.tool.name == "a").unwrap();
    assert_eq!(
        changed.accepted.as_ref().unwrap().description.as_deref(),
        Some("x")
    );

    assert_eq!(accept(&conn, "s", Some(&["a".to_string()])).unwrap(), 1);
    assert_eq!(state(&conn, "a"), McpToolState::Accepted);
    assert_eq!(accept(&conn, "s", None).unwrap(), 1);
    assert_eq!(state(&conn, "c"), McpToolState::Accepted);
}

#[test]
fn unchanged_resync_reports_nothing_and_auto_accept_works() {
    let mut conn = conn();
    sync(&mut conn, "s", &[tool("a", "x")], false, 1).unwrap();
    assert!(sync(&mut conn, "s", &[tool("a", "x")], false, 2)
        .unwrap()
        .is_empty());
    let auto = sync(&mut conn, "s", &[tool("a", "x"), tool("n", "y")], true, 3).unwrap();
    assert!(auto.new.is_empty());
    assert_eq!(state(&conn, "n"), McpToolState::Accepted);
}

#[test]
fn removed_tools_purge_after_retention() {
    let mut conn = conn();
    sync(&mut conn, "s", &[tool("a", "x"), tool("b", "y")], false, 0).unwrap();
    sync(&mut conn, "s", &[tool("a", "x")], false, 1).unwrap();
    let later = 1 + REMOVED_TOOL_RULE_RETENTION_DAYS * MS_PER_DAY + 1;
    sync(&mut conn, "s", &[tool("a", "x")], false, later).unwrap();
    assert_eq!(list(&conn, "s").unwrap().len(), 1);
}

/// 改造前 `service_view::summary` 的计数：逐条解码后按状态数。
fn legacy_counts(conn: &Connection, server_id: &str) -> ToolCounts {
    let rows = list(conn, server_id).unwrap();
    let tally = |state: McpToolState| rows.iter().filter(|row| row.state == state).count();
    let to_u32 = |n: usize| u32::try_from(n).unwrap();
    ToolCounts {
        total: to_u32(
            rows.iter()
                .filter(|row| row.state != McpToolState::Removed)
                .count(),
        ),
        new: to_u32(tally(McpToolState::New)),
        changed: to_u32(tally(McpToolState::Changed)),
    }
}

/// 直接写一行（造解不出 `ToolDef` 的脏数据，以及已确认基线下的任意状态）。
fn insert_raw(conn: &Connection, server: &str, name: &str, json: &str, accepted: Option<&str>) {
    conn.execute(
        "INSERT INTO mcp_tool_snapshot (server_id, tool_name, current_json, current_hash,
             accepted_json, accepted_hash, first_seen_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, 'h', ?4, ?4, 0, 0)",
        params![server, name, json, accepted],
    )
    .unwrap();
}

/// 四种状态各有在场与已删除的：b 已确认、a 变更、f 新增；d（已确认）/ g（变更）/ e（新增）已删除。
fn seed_all_states(conn: &mut Connection) {
    let base = [
        tool("a", "1"),
        tool("b", "1"),
        tool("d", "1"),
        tool("g", "1"),
    ];
    sync(conn, "s", &base, false, 1).unwrap();
    let second = [
        tool("a", "2"),
        tool("b", "1"),
        tool("d", "1"),
        tool("g", "2"),
        tool("e", "1"),
    ];
    sync(conn, "s", &second, false, 2).unwrap();
    sync(
        conn,
        "s",
        &[tool("a", "2"), tool("b", "1"), tool("f", "1")],
        false,
        3,
    )
    .unwrap();
    sync(conn, "t", &[tool("x", "1")], false, 1).unwrap();
}

const UNDECODABLE: &[&str] = &[
    "not json",
    r#"{"name":"m"}"#,
    r#"{"name":1,"input_schema":{}}"#,
    r#"{"name":"m","input_schema":{},"title":5}"#,
    r#"{"name":"m","input_schema":{},"description":["x"]}"#,
    r#"["m",null,null,1,2,3,4,5]"#,
];

#[test]
fn sql_counts_match_decoding_counts_for_every_state() {
    let mut conn = conn();
    seed_all_states(&mut conn);
    let expected = |name: &str| {
        list(&conn, "s")
            .unwrap()
            .into_iter()
            .find(|r| r.tool.name == name)
    };
    for (name, state) in [
        ("a", McpToolState::Changed),
        ("b", McpToolState::Accepted),
        ("f", McpToolState::New),
        ("d", McpToolState::Removed),
        ("g", McpToolState::Removed),
        ("e", McpToolState::Removed),
    ] {
        assert_eq!(expected(name).unwrap().state, state, "{name}");
    }
    let sql = counts(&conn, "s").unwrap();
    assert_eq!(sql, legacy_counts(&conn, "s"));
    assert_eq!(
        sql,
        ToolCounts {
            total: 3,
            new: 1,
            changed: 1
        }
    );
    let all = counts_by_server(&conn).unwrap();
    assert_eq!(all.get("s"), Some(&sql));
    assert_eq!(all.get("t").copied(), Some(legacy_counts(&conn, "t")));
}

#[test]
fn sql_counts_skip_rows_that_decoding_skips() {
    let mut conn = conn();
    seed_all_states(&mut conn);
    for (index, json) in UNDECODABLE.iter().enumerate() {
        insert_raw(&conn, "s", &format!("bad{index}"), json, None);
        insert_raw(&conn, "u", &format!("bad{index}"), json, Some("h0"));
    }
    // 能解码的最小写法（只有必填字段、可选字段为 null）照常计数。
    insert_raw(
        &conn,
        "u",
        "ok",
        r#"{"name":"ok","input_schema":null,"title":null}"#,
        None,
    );
    for server in ["s", "t", "u", "missing"] {
        assert_eq!(
            counts(&conn, server).unwrap(),
            legacy_counts(&conn, server),
            "{server}"
        );
    }
    assert_eq!(
        counts(&conn, "u").unwrap(),
        ToolCounts {
            total: 1,
            new: 1,
            changed: 0
        }
    );
    assert_eq!(counts(&conn, "missing").unwrap(), ToolCounts::default());
    let all = counts_by_server(&conn).unwrap();
    for server in ["s", "t", "u"] {
        assert_eq!(all.get(server).copied(), Some(legacy_counts(&conn, server)));
    }
    assert!(!all.contains_key("missing"));
}

#[test]
fn hash_ignores_meta_and_output_schema() {
    let base = tool("a", "x");
    let mut other = base.clone();
    other.meta = Some(json!({"k": 1}));
    other.output_schema = Some(json!({"type": "object"}));
    assert_eq!(base.definition_hash(), other.definition_hash());
    other.annotations = json!({"readOnlyHint": true});
    assert_ne!(base.definition_hash(), other.definition_hash());
}
