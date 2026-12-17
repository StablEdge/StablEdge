use super::*;
use crate::mcp::catalog::tests::{add_server, conn, tool};
use crate::mcp::catalog::{self};
use crate::mcp::policy::McpPolicy;

fn request(query: &str) -> SearchRequest {
    SearchRequest {
        query: query.into(),
        limit: None,
        server: None,
        thread_id: None,
    }
}

fn sample() -> Catalog {
    let mut conn = conn();
    let many: Vec<_> = (0..8)
        .map(|i| tool(&format!("issue_{i}"), "create issue", json!({})))
        .collect();
    add_server(&mut conn, "s1", "github", &many);
    add_server(
        &mut conn,
        "s2",
        "files",
        &[tool(
            "read_file",
            "Read a file\u{200B} from disk",
            json!({}),
        )],
    );
    catalog::load(&conn, &McpPolicy::default(), None).unwrap()
}

#[test]
fn search_scores_and_caps_per_server() {
    let catalog = sample();
    let result = search(&catalog, &request("issue"));
    assert_eq!(result.items.len(), SEARCH_MAX_PER_SERVER);
    assert!(result
        .items
        .iter()
        .all(|item| item.server == "github" && item.kind == "mcp"));
    assert!(result.items[0].server_note.is_some());
    assert!(result.items[1].server_note.is_none());
    assert!(result
        .items
        .iter()
        .all(|item| item.annotations_self_reported));

    let read = search(&catalog, &request("read"));
    assert_eq!(read.items[0].name, "mcp__files__read_file");
    assert!(!read.items[0].summary.contains('\u{200B}'));
}

#[test]
fn server_and_select_prefixes() {
    let catalog = sample();
    let scoped = search(&catalog, &request("server:files"));
    assert_eq!(scoped.items.len(), 1);
    let selected = search(
        &catalog,
        &request("select:mcp__github__issue_7,mcp__files__read_file"),
    );
    let names: Vec<&str> = selected.items.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(names, vec!["mcp__github__issue_7", "mcp__files__read_file"]);
    assert!(search(&catalog, &request("nothing-matches"))
        .items
        .is_empty());
}

#[test]
fn describe_returns_schema_and_limits_names() {
    let catalog = sample();
    let described = describe(
        &catalog,
        &DescribeRequest {
            names: vec!["mcp__files__read_file".into(), "mcp__x__y".into()],
            thread_id: None,
        },
    )
    .unwrap();
    assert_eq!(described.tools.len(), 1);
    assert_eq!(described.tools[0].input_schema["type"], "object");
    let too_many = DescribeRequest {
        names: vec!["a".into(); DESCRIBE_MAX_NAMES + 1],
        thread_id: None,
    };
    assert_eq!(
        describe(&catalog, &too_many).unwrap_err().code,
        LOCAL_MCP_INVALID_ARGUMENTS
    );
}

#[test]
fn oversized_schema_is_trimmed_to_top_level() {
    let big: serde_json::Map<String, Value> = (0..400)
        .map(|i| {
            (
                format!("p{i}"),
                json!({"type": "string", "description": "x".repeat(40)}),
            )
        })
        .collect();
    let schema = json!({"type": "object", "properties": big, "required": ["p1"]});
    let (trimmed, cut) = inline_schema(&schema);
    assert!(cut);
    assert_eq!(trimmed["properties"]["p1"], json!({"type": "string"}));
    assert_eq!(trimmed["required"], json!(["p1"]));
}
