use serde_json::{json, Value};

use super::*;

fn written(write: impl FnOnce(&mut Writer<&mut Vec<u8>>)) -> Vec<Value> {
    let mut buf = Vec::new();
    {
        let mut writer = Writer::new(&mut buf);
        write(&mut writer);
    }
    String::from_utf8(buf)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn parses_requests_notifications_and_responses() {
    assert_eq!(
        Incoming::parse(
            r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1}}"#
        ),
        Ok(Incoming::Request {
            id: json!(0),
            method: "initialize".into(),
            params: json!({"protocolVersion": 1}),
        })
    );
    assert_eq!(
        Incoming::parse(
            r#"{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s"}}"#
        ),
        Ok(Incoming::Notification {
            method: "session/cancel".into(),
            params: json!({"sessionId": "s"}),
        })
    );
    assert_eq!(
        Incoming::parse(r#"{"jsonrpc":"2.0","id":"x","method":"session/list"}"#),
        Ok(Incoming::Request {
            id: json!("x"),
            method: "session/list".into(),
            params: Value::Null,
        })
    );
    assert_eq!(
        Incoming::parse(r#"{"jsonrpc":"2.0","id":2,"result":{"outcome":{"outcome":"cancelled"}}}"#),
        Ok(Incoming::Response {
            id: json!(2),
            result: Ok(json!({"outcome": {"outcome": "cancelled"}})),
        })
    );
    assert_eq!(
        Incoming::parse(r#"{"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"x"}}"#),
        Ok(Incoming::Response {
            id: json!(3),
            result: Err(json!({"code": -32603, "message": "x"})),
        })
    );
}

#[test]
fn bad_lines_answer_with_null_id() {
    assert_eq!(Incoming::parse("not json"), Err(Value::Null));
    assert_eq!(Incoming::parse(r#"{"jsonrpc":"2.0"}"#), Err(Value::Null));
}

#[test]
fn writes_one_line_per_message() {
    let lines = written(|writer| {
        writer.result(&json!(1), json!({}));
        writer.notify("session/update", json!({"sessionId": "s"}));
        writer.error(&json!(2), &RpcError::method_not_found("x/y"));
    });
    assert_eq!(
        lines,
        vec![
            json!({"jsonrpc": "2.0", "id": 1, "result": {}}),
            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s"}}),
            json!({"jsonrpc": "2.0", "id": 2, "error": {"code": errors::METHOD_NOT_FOUND, "message": "x/y"}}),
        ]
    );
}

#[test]
fn reverse_request_ids_count_from_zero() {
    let mut ids = Vec::new();
    let lines = written(|writer| {
        ids.push(writer.request("session/request_permission", json!({})));
        ids.push(writer.request("elicitation/create", json!({})));
    });
    assert_eq!(ids, vec![0, 1]);
    assert_eq!(lines[1]["id"], json!(1));
    assert_eq!(lines[1]["method"], json!("elicitation/create"));
}

#[test]
fn errors_carry_the_host_code_in_data() {
    let lines = written(|writer| {
        let error = RpcError::new(errors::AUTH_REQUIRED, "login").with_code("TUI_BRIDGE_NOT_READY");
        writer.error(&json!(5), &error);
        writer.error(&json!(6), &RpcError::session_not_found("t9"));
    });
    assert_eq!(
        lines[0]["error"],
        json!({"code": -32000, "message": "login", "data": {"code": "TUI_BRIDGE_NOT_READY"}})
    );
    assert_eq!(lines[1]["error"]["code"], json!(errors::NOT_FOUND));
    assert_eq!(lines[1]["error"]["data"], json!({"sessionId": "t9"}));
}

#[test]
fn custom_turn_code_avoids_reserved_ranges() {
    let reserved =
        |code: i64| (-32768..=-32000).contains(&code) || (-32899..=-32800).contains(&code);
    assert!(!reserved(errors::TURN_FAILED));
}
