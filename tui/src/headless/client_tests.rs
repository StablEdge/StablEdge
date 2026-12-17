use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::*;

/// 本机一对连接：`(客户端写一侧 + 读线程, 假宿主那一端)`。
fn pair() -> (HostClient, Pump<HostFrame>, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (host, _) = listener.accept().unwrap();
    let (tx, rx) = mpsc::channel();
    spawn_reader(BufReader::new(client.try_clone().unwrap()), tx);
    (HostClient::new(client), Pump::new(rx), host)
}

fn read_request(host: &TcpStream) -> Value {
    let mut line = String::new();
    BufReader::new(host).read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

fn write_line(mut host: &TcpStream, value: Value) {
    writeln!(host, "{value}").unwrap();
}

#[test]
fn parses_events_and_replies() {
    let event = HostFrame::parse(br#"{"event":"turn_end","data":{"stream_id":"s"}}"#);
    assert!(matches!(event, Some(HostFrame::Event { ref name, .. }) if name == "turn_end"));
    let reply = HostFrame::parse(br#"{"id":3,"result":{"ok":true}}"#);
    assert!(matches!(
        reply,
        Some(HostFrame::Reply {
            id: 3,
            result: Ok(_)
        })
    ));
    let error =
        HostFrame::parse(br#"{"id":4,"error":{"code":"TUI_BRIDGE_TURN_BUSY","message":"busy"}}"#);
    let Some(HostFrame::Reply {
        result: Err(error), ..
    }) = error
    else {
        panic!("expected an error reply");
    };
    assert_eq!(error.code, "TUI_BRIDGE_TURN_BUSY");
    assert!(HostFrame::parse(b"not json").is_none());
}

#[test]
fn call_returns_its_reply_and_keeps_earlier_pushes_in_order() {
    let (mut client, mut pump, host) = pair();
    let worker = std::thread::spawn(move || {
        let request = read_request(&host);
        assert_eq!(request["method"], "turn.send");
        assert_eq!(request["id"], 1);
        write_line(
            &host,
            json!({"event": "stream", "data": {"type": "token", "stream_id": "s"}}),
        );
        write_line(&host, json!({"id": 99, "result": {}}));
        write_line(&host, json!({"id": 1, "result": {"stream_id": "s"}}));
        host
    });
    let reply = pump
        .call(&mut client, "turn.send", json!({"text": "hi"}), None)
        .unwrap();
    assert_eq!(reply["stream_id"], "s");
    let _host = worker.join().unwrap();
    assert!(matches!(pump.next(), Some(HostFrame::Event { ref name, .. }) if name == "stream"));
    assert!(matches!(pump.next(), Some(HostFrame::Reply { id: 99, .. })));
}

#[test]
fn ids_increase_per_request() {
    let (mut client, _pump, host) = pair();
    assert_eq!(client.send("a", json!({})).unwrap(), 1);
    assert_eq!(client.send("b", json!({})).unwrap(), 2);
    assert_eq!(read_request(&host)["id"], 1);
}

#[test]
fn call_reports_remote_errors() {
    let (mut client, mut pump, host) = pair();
    let worker = std::thread::spawn(move || {
        read_request(&host);
        write_line(
            &host,
            json!({"id": 1, "error": {"code": "TUI_BRIDGE_NOT_READY", "message": "login"}}),
        );
        host
    });
    let error = pump
        .call(&mut client, "turn.send", json!({}), None)
        .unwrap_err();
    let _host = worker.join().unwrap();
    assert!(matches!(error, CallError::Remote(ref e) if e.code == "TUI_BRIDGE_NOT_READY"));
}

#[test]
fn call_times_out_at_the_deadline() {
    let (mut client, mut pump, _host) = pair();
    let deadline = Instant::now() + Duration::from_millis(50);
    let error = pump
        .call(&mut client, "threads.create", json!({}), Some(deadline))
        .unwrap_err();
    assert_eq!(error, CallError::Timeout);
}

#[test]
fn closed_connection_is_reported_once_and_kept_for_the_loop() {
    let (mut client, mut pump, host) = pair();
    let worker = std::thread::spawn(move || {
        read_request(&host);
        drop(host);
    });
    let error = pump
        .call(&mut client, "turn.send", json!({}), None)
        .unwrap_err();
    worker.join().unwrap();
    assert!(matches!(error, CallError::Lost { .. }));
    assert!(matches!(pump.next(), Some(HostFrame::Closed { .. })));
    assert!(matches!(
        pump.call(&mut client, "turn.send", json!({}), None),
        Err(CallError::Lost { .. })
    ));
}
