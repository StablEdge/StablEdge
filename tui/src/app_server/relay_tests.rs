use std::net::TcpStream;
use std::time::Duration;

use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::super::codes::{
    APP_SERVER_HELLO_REQUIRED, APP_SERVER_HOST_UNAVAILABLE, EXIT_HANDSHAKE_REJECTED,
    EXIT_HELLO_REQUIRED, EXIT_HOST_LOST, EXIT_HOST_UNAVAILABLE, EXIT_OK, HOST_LOST_CLOSED,
    HOST_LOST_EVENT,
};
use super::super::test_support::{line, shell_input, FakeHost, HelloReply, TOKEN};
use super::{run, with_token, HostLink};
use crate::protocol::codes;

/// 直接连假宿主的宿主一侧（不读桥文件），数一数开了几次连接。
struct Direct {
    port: Option<u16>,
    opens: usize,
}

impl HostLink for Direct {
    fn open(&mut self) -> Result<(TcpStream, Zeroizing<String>), String> {
        self.opens += 1;
        let port = self.port.ok_or("no host")?;
        let stream = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
        Ok((stream, Zeroizing::new(TOKEN.to_owned())))
    }
}

fn direct(host: &FakeHost) -> Direct {
    Direct {
        port: Some(host.port),
        opens: 0,
    }
}

fn hello(id: u64, params: Value) -> Vec<u8> {
    line(json!({ "jsonrpc": "2.0", "id": id, "method": "hello", "params": params }))
}

/// 跑一次：`lines` 依次写进 stdin，`keep_open` 时 stdin 一直不关（等宿主断开）。
fn run_with(link: &mut Direct, lines: Vec<Vec<u8>>, keep_open: bool) -> (i32, Vec<Value>, String) {
    let (tx, input) = shell_input();
    for bytes in lines {
        tx.send(bytes).expect("send");
    }
    let keep = keep_open.then_some(tx);
    let (mut out, mut log) = (Vec::new(), Vec::new());
    let code = run(link, input, &mut out, &mut log);
    drop(keep);
    let stdout = String::from_utf8(out).expect("utf8");
    let frames = stdout
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).expect("stdout line is JSON"))
        .collect();
    (code, frames, String::from_utf8(log).expect("utf8"))
}

#[test]
fn stdout_carries_only_protocol_frames() {
    let host = FakeHost::start(HelloReply::Accept, Some(1));
    let request =
        line(json!({ "id": 2, "method": "threads.list", "params": { "q": "private text" } }));
    let (code, frames, log) =
        run_with(&mut direct(&host), vec![hello(1, json!({})), request], true);
    assert_eq!(code, EXIT_HOST_LOST);
    assert!(frames.len() >= 4, "{frames:?}");
    for frame in &frames {
        assert!(frame.is_object());
        assert!(
            frame.get("id").is_some() || frame.get("event").is_some(),
            "{frame}"
        );
    }
    let last = frames.last().expect("frames");
    assert_eq!(last["event"], HOST_LOST_EVENT);
    assert_eq!(last["data"]["reason"], HOST_LOST_CLOSED);
    // 日志只在 stderr，而且不记正文。
    assert!(log.contains("[app-server]"));
    assert!(!log.contains("private text") && !log.contains("threads.list"));
}

#[test]
fn hello_token_is_replaced_with_the_bridge_token() {
    let host = FakeHost::start(HelloReply::Accept, None);
    for params in [json!({}), json!({ "token": "wrong" })] {
        let (code, frames, _) = run_with(&mut direct(&host), vec![hello(1, params)], false);
        assert_eq!(code, EXIT_OK);
        assert!(!frames[0].to_string().contains(TOKEN));
    }
    assert_eq!(*host.tokens.lock().expect("lock"), vec![TOKEN, TOKEN]);
}

#[test]
fn unauthorized_is_retried_once() {
    let host = FakeHost::start(HelloReply::Unauthorized, None);
    let mut link = direct(&host);
    let (code, frames, _) = run_with(&mut link, vec![hello(3, json!({}))], true);
    assert_eq!(code, EXIT_HANDSHAKE_REJECTED);
    assert_eq!(link.opens, 2);
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["error"]["code"], codes::UNAUTHORIZED);
}

#[test]
fn version_rejection_is_not_retried() {
    let host = FakeHost::start(HelloReply::TooOld, None);
    let mut link = direct(&host);
    let (code, frames, _) = run_with(&mut link, vec![hello(3, json!({}))], true);
    assert_eq!(code, EXIT_HANDSHAKE_REJECTED);
    assert_eq!(link.opens, 1);
    assert_eq!(frames[0]["error"]["code"], codes::PROTOCOL_TOO_OLD);
}

#[test]
fn first_line_must_be_hello() {
    let not_hello = line(json!({ "id": 7, "method": "threads.list" }));
    for (first, id) in [(not_hello, 7), (b"not json\n".to_vec(), 0)] {
        let mut link = Direct {
            port: None,
            opens: 0,
        };
        let (code, frames, _) = run_with(&mut link, vec![first], true);
        assert_eq!(code, EXIT_HELLO_REQUIRED);
        assert_eq!(link.opens, 0, "不该去连宿主");
        assert_eq!(frames[0]["id"], id);
        assert_eq!(frames[0]["error"]["code"], APP_SERVER_HELLO_REQUIRED);
        assert!(frames[0]["error"]["message_key"].is_string());
    }
}

#[test]
fn unreachable_host_answers_host_unavailable() {
    let mut link = Direct {
        port: None,
        opens: 0,
    };
    let (code, frames, _) = run_with(&mut link, vec![hello(5, json!({}))], true);
    assert_eq!(code, EXIT_HOST_UNAVAILABLE);
    assert_eq!(frames[0]["id"], 5);
    assert_eq!(frames[0]["error"]["code"], APP_SERVER_HOST_UNAVAILABLE);
}

#[test]
fn stdin_eof_closes_the_host_connection() {
    let host = FakeHost::start(HelloReply::Accept, None);
    let request = line(json!({ "id": 2, "method": "threads.list" }));
    let (code, _, _) = run_with(
        &mut direct(&host),
        vec![hello(1, json!({})), request],
        false,
    );
    assert_eq!(code, EXIT_OK);
    host.closed
        .recv_timeout(Duration::from_secs(5))
        .expect("宿主那边的连接被关掉");
}

#[test]
fn token_overrides_any_params_shape() {
    for params in [
        json!(5),
        json!(null),
        json!({ "token": "x", "client_info": {} }),
    ] {
        let line = with_token(
            &json!({ "id": 1, "method": "hello", "params": params }),
            "t",
        );
        assert_eq!(line["params"]["token"], "t");
    }
    let bare = with_token(&json!({ "id": 1, "method": "hello" }), "t");
    assert_eq!(bare["params"], json!({ "token": "t" }));
}
