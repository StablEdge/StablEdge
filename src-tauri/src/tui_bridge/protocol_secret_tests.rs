use std::collections::BTreeSet;
use std::path::Path;

use serde_json::json;

use super::*;

/// 终端那份表（相对宿主 crate 根）。
const CLIENT_TABLE: &[&str] = &["..", "tui", "src", "protocol", "secret_methods.rs"];
/// 终端表的数组名：从它开始、到第一个 `];` 为止取字面值。
const CLIENT_TABLE_START: &str = "pub const SENSITIVE_METHODS";
const CLIENT_TABLE_END: &str = "];";

fn client_table() -> BTreeSet<String> {
    let mut path = Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf();
    for part in CLIENT_TABLE {
        path.push(part);
    }
    let source = std::fs::read_to_string(&path).expect("read tui secret_methods.rs");
    let start = source.find(CLIENT_TABLE_START).expect("client table");
    let body = &source[start..];
    let body = &body[..body.find(CLIENT_TABLE_END).expect("client table end")];
    body.lines()
        .map(str::trim)
        .filter(|line| !line.starts_with("//"))
        .filter_map(|line| {
            let open = line.find('"')?;
            let rest = &line[open + 1..];
            Some(rest[..rest.find('"')?].to_owned())
        })
        .collect()
}

#[test]
fn host_and_client_tables_match() {
    let host: BTreeSet<String> = SENSITIVE_METHODS.iter().map(|m| (*m).to_owned()).collect();
    assert_eq!(host.len(), SENSITIVE_METHODS.len(), "表里有重复");
    assert_eq!(host, client_table());
}

#[test]
fn hello_token_and_secret_methods_are_sensitive() {
    assert!(is_sensitive(methods::HELLO));
    assert!(is_sensitive(manage::methods::MCP_SECRET_SET));
    assert!(is_sensitive(methods::PLUGIN_OAUTH_COMPLETE_MANUAL));
    assert!(is_sensitive(browser::methods::CREDENTIALS_UPSERT));
    assert!(!is_sensitive(methods::THREADS_LIST));
}

#[test]
fn scrub_clears_every_string_in_nested_values() {
    let mut value = json!({
        "token": "abc",
        "nested": {"password": "p", "list": ["x", {"deep": "y"}, 3, true, null]},
    });
    scrub(&mut value);
    assert_eq!(
        value,
        json!({
            "token": "",
            "nested": {"password": "", "list": ["", {"deep": ""}, 3, true, null]},
        })
    );
}

#[test]
fn scrub_request_only_touches_sensitive_methods() {
    let line = r#"{"id":1,"method":"mcp.secret.set","params":{"value":"s3cret"}}"#;
    let mut request: Request = serde_json::from_str(line).unwrap();
    scrub_request(&mut request);
    assert_eq!(request.params["value"], "");

    let line = r#"{"id":2,"method":"threads.list","params":{"q":"keep"}}"#;
    let mut request: Request = serde_json::from_str(line).unwrap();
    scrub_request(&mut request);
    assert_eq!(request.params["q"], "keep");
}
