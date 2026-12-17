use serde_json::{json, Value};

use super::*;
use crate::headless::acp::rpc::errors;

fn catalog() -> Value {
    json!({
        "keys": ["m1", "m2"],
        "current": "m2",
        "current_effort": "high",
        "items": [
            {"key": "m1", "display_name": "Model One", "description": "fast", "thinking_efforts": []},
            {"key": "m2", "display_name": "Model Two", "thinking_efforts": [
                {"id": "low", "display_name": "Low", "is_default": false},
                {"id": "high", "display_name": "High", "is_default": true}
            ]}
        ]
    })
}

fn ids(options: &[ConfigOption]) -> Vec<&str> {
    options.iter().map(|option| option.id.as_str()).collect()
}

#[test]
fn new_session_takes_mode_and_catalog_defaults() {
    let session = Session::new(None, &catalog());
    assert_eq!(session.mode, DEFAULT_MODE);
    assert_eq!(session.model.as_deref(), Some("m2"));
    assert_eq!(session.effort.as_deref(), Some("high"));
    assert_eq!(Session::new(Some("plan"), &catalog()).mode, "plan");
    // 不给 team / focus 等不在列表里的模式。
    assert_eq!(Session::new(Some("team"), &catalog()).mode, DEFAULT_MODE);
}

#[test]
fn modes_list_every_mode() {
    let modes = Session::new(Some("chat"), &catalog()).modes();
    assert_eq!(modes.current_mode_id, "chat");
    let ids: Vec<&str> = modes
        .available_modes
        .iter()
        .map(|mode| mode.id.as_str())
        .collect();
    assert_eq!(ids, MODES.to_vec());
}

#[test]
fn config_options_are_complete_and_ordered() {
    let session = Session::new(None, &catalog());
    let options = session.config_options(&catalog());
    assert_eq!(
        ids(&options),
        vec![config::MODE, config::MODEL, config::EFFORT]
    );
    assert_eq!(options[1].current_value, "m2");
    assert_eq!(options[1].category, config::CATEGORY_MODEL);
    assert_eq!(options[1].options[0].name, "Model One");
    assert_eq!(options[1].options[0].description.as_deref(), Some("fast"));
    assert_eq!(options[2].current_value, "high");
    assert_eq!(options[2].category, config::CATEGORY_EFFORT);
    assert!(options.iter().all(|option| option.kind == config::SELECT));
}

#[test]
fn effort_option_only_when_the_model_has_efforts() {
    let mut session = Session::new(None, &catalog());
    session.model = Some("m1".into());
    assert_eq!(
        ids(&session.config_options(&catalog())),
        vec![config::MODE, config::MODEL]
    );
    let empty = json!({"items": []});
    assert_eq!(
        ids(&Session::new(None, &empty).config_options(&empty)),
        vec![config::MODE]
    );
}

#[test]
fn unknown_remembered_model_falls_back_to_first() {
    let mut session = Session::new(None, &catalog());
    session.model = Some("gone".into());
    session.effort = None;
    assert_eq!(session.current_model(&catalog()).as_deref(), Some("m1"));
}

#[test]
fn effort_falls_back_to_the_default_one() {
    let mut session = Session::new(None, &catalog());
    session.effort = Some("bogus".into());
    let options = session.config_options(&catalog());
    assert_eq!(options[2].current_value, "high");
}

#[test]
fn parse_change_validates_against_the_options() {
    let session = Session::new(None, &catalog());
    let catalog = catalog();
    let change = |id: &str, value: Value| parse_change(&session, &catalog, id, &value);
    assert_eq!(
        change(config::MODE, json!("plan")),
        Ok(Change::Mode("plan".into()))
    );
    assert_eq!(
        change(config::MODEL, json!("m1")),
        Ok(Change::Model("m1".into()))
    );
    assert_eq!(
        change(config::EFFORT, json!("low")),
        Ok(Change::Effort("low".into()))
    );
    for (id, value) in [
        (config::MODE, json!("team")),
        (config::MODEL, json!("m9")),
        (config::EFFORT, json!("max")),
        (config::MODE, json!(true)),
        ("temperature", json!("1")),
    ] {
        assert_eq!(
            change(id, value).unwrap_err().code,
            errors::INVALID_PARAMS,
            "{id}"
        );
    }
}

#[test]
fn cursor_is_a_decimal_offset() {
    assert_eq!(parse_cursor(None), Ok(0));
    assert_eq!(parse_cursor(Some("50")), Ok(50));
    assert_eq!(
        parse_cursor(Some("abc")).unwrap_err().code,
        errors::INVALID_PARAMS
    );
}

fn local_dir(name: &str) -> String {
    std::env::temp_dir()
        .join(name)
        .to_string_lossy()
        .into_owned()
}

#[test]
fn list_only_shows_threads_in_local_workspaces() {
    let (a, b) = (local_dir("acp-list-a"), local_dir("acp-list-b"));
    let workspaces = json!([
        {"uuid": "wa", "name": "a", "path": a, "kind": "local"},
        {"uuid": "wb", "name": "b", "path": b, "kind": "local"},
        {"uuid": "ws", "name": "s", "path": "/remote", "kind": "ssh"}
    ]);
    let threads = json!([
        {"id": "t1", "title": "One", "updated_at": 0, "workspace_uuid": "wa"},
        {"id": "t2", "title": "", "updated_at": 1000, "workspace_uuid": "wb"},
        {"id": "t3", "title": "Remote", "workspace_uuid": "ws"},
        {"id": "t4", "title": "Global", "workspace_uuid": null}
    ]);
    let page = list_page(&threads, &workspaces, None, 0);
    let ids: Vec<&str> = page
        .sessions
        .iter()
        .map(|info| info.session_id.as_str())
        .collect();
    assert_eq!(ids, vec!["t1", "t2"]);
    assert_eq!(page.sessions[0].cwd, a);
    assert_eq!(page.sessions[0].title.as_deref(), Some("One"));
    assert_eq!(
        page.sessions[0].updated_at.as_deref(),
        Some("1970-01-01T00:00:00.000Z")
    );
    assert_eq!(page.sessions[1].title, None);
    assert_eq!(page.next_cursor, None);

    let only_b = list_page(&threads, &workspaces, Some(b.as_str()), 0);
    assert_eq!(only_b.sessions.len(), 1);
    assert_eq!(only_b.sessions[0].session_id, "t2");
}

#[test]
fn list_pages_by_offset() {
    let dir = local_dir("acp-list-pages");
    let workspaces = json!([{"uuid": "w", "path": dir, "kind": "local"}]);
    let rows: Vec<Value> = (0..LIST_PAGE + 3)
        .map(|index| json!({"id": format!("t{index}"), "workspace_uuid": "w"}))
        .collect();
    let threads = Value::Array(rows);
    let first = list_page(&threads, &workspaces, None, 0);
    assert_eq!(first.sessions.len(), LIST_PAGE);
    assert_eq!(first.next_cursor, Some(LIST_PAGE.to_string()));
    let offset = parse_cursor(first.next_cursor.as_deref()).unwrap();
    let second = list_page(&threads, &workspaces, None, offset);
    assert_eq!(second.sessions.len(), 3);
    assert_eq!(second.next_cursor, None);
    assert!(list_page(&threads, &workspaces, None, offset + 100)
        .sessions
        .is_empty());
}

#[test]
fn iso_time_is_utc_with_millis() {
    assert_eq!(
        iso_time(1_700_000_000_123).as_deref(),
        Some("2023-11-14T22:13:20.123Z")
    );
}
