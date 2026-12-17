use super::*;

#[test]
fn bridge_file_pid_is_optional() {
    let with: BridgeFile =
        serde_json::from_str(r#"{"version":1,"port":2,"token":"t","pid":42}"#).unwrap();
    assert_eq!(with.pid, Some(42));
    let without: BridgeFile =
        serde_json::from_str(r#"{"version":1,"port":2,"token":"t"}"#).unwrap();
    assert_eq!(without.pid, None);
}

#[test]
fn replies_and_events_are_told_apart() {
    let ok = parse_line(r#"{"id":3,"result":{"a":1}}"#);
    assert!(matches!(
        ok,
        Some(Msg::Reply {
            id: 3,
            result: Ok(_)
        })
    ));
    let null = parse_line(r#"{"id":5,"result":null}"#);
    assert!(matches!(
        null,
        Some(Msg::Reply {
            id: 5,
            result: Ok(Value::Null)
        })
    ));
    let err = parse_line(r#"{"id":4,"error":{"code":"X","message":"m"}}"#);
    match err {
        Some(Msg::Reply { result: Err(e), .. }) => assert_eq!(e.code, "X"),
        _ => panic!("expected error reply"),
    }
    let event = parse_line(r#"{"event":"stream","data":{"type":"token"}}"#);
    assert!(matches!(event, Some(Msg::Event { ref name, .. }) if name == "stream"));
    // 不认识的事件照样交给主循环（那里不认识就忽略），多出来的字段不影响解析。
    let future = parse_line(r#"{"event":"future_event","data":{},"extra":1}"#);
    assert!(matches!(future, Some(Msg::Event { ref name, .. }) if name == "future_event"));
    let extra = parse_line(r#"{"id":7,"result":{},"trace":"x"}"#);
    assert!(matches!(
        extra,
        Some(Msg::Reply {
            id: 7,
            result: Ok(_)
        })
    ));
    assert!(parse_line("not json").is_none());
}

#[test]
fn throttled_error_keeps_seconds_and_hides_code() {
    let line = r#"{"id":6,"error":{"code":"TUI_BRIDGE_LOGIN_THROTTLED","message":"m","retry_after_seconds":27}}"#;
    let Some((_, Err(error))) = parse_reply(&serde_json::from_str(line).unwrap()) else {
        panic!("expected error reply");
    };
    assert_eq!(error.retry_after_seconds, Some(27));
    assert_eq!(error.to_string(), "m");
}

#[test]
fn stale_bridge_file_is_removed_only_when_unchanged() {
    let old = br#"{"version":1,"port":1,"token":"a"}"#.as_slice();
    let fresh = br#"{"version":1,"port":2,"token":"b"}"#.as_slice();
    // 起宿主前看到的那份还在：是死的，删。
    assert!(stale_file_unchanged(Some(old), Some(old)));
    // 别的窗口拉起的宿主刚写了新的：不能删。
    assert!(!stale_file_unchanged(Some(old), Some(fresh)));
    // 本来没有、或者已经没了：不用删。
    assert!(!stale_file_unchanged(None, Some(fresh)));
    assert!(!stale_file_unchanged(Some(old), None));
    assert!(!stale_file_unchanged(None, None));
}

#[test]
fn reconnected_bridge_keeps_request_ids_increasing() {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    let old_stream = TcpStream::connect(addr).unwrap();
    let new_stream = TcpStream::connect(addr).unwrap();
    let old = Bridge {
        stream: old_stream,
        next_id: 9,
    };
    let mut fresh = Bridge {
        stream: new_stream,
        next_id: 1,
    };
    fresh.carry_ids(&old);
    assert_eq!(fresh.next_id, 9);
}
