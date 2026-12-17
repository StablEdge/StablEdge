use super::*;

#[test]
fn encodes_request_with_optional_session() {
    let plain = encode_request(7, "Target.getTargets", &json!({}), None);
    let v: Value = serde_json::from_str(&plain).unwrap();
    assert_eq!(v["id"], 7);
    assert_eq!(v["method"], "Target.getTargets");
    assert!(v.get("sessionId").is_none());

    let scoped = encode_request(
        8,
        "Page.navigate",
        &json!({"url": "about:blank"}),
        Some("S1"),
    );
    let v: Value = serde_json::from_str(&scoped).unwrap();
    assert_eq!(v["sessionId"], "S1");
    assert_eq!(v["params"]["url"], "about:blank");
}

#[test]
fn decodes_success_response() {
    let incoming = decode_incoming(r#"{"id":3,"result":{"targetId":"T1"}}"#).unwrap();
    assert_eq!(
        incoming,
        Incoming::Response {
            id: 3,
            result: Ok(json!({"targetId": "T1"}))
        }
    );
}

#[test]
fn decodes_error_response_with_data() {
    let incoming =
        decode_incoming(r#"{"id":4,"error":{"code":-32000,"message":"boom","data":"why"}}"#)
            .unwrap();
    assert_eq!(
        incoming,
        Incoming::Response {
            id: 4,
            result: Err("boom (why)".to_string())
        }
    );
}

#[test]
fn decodes_event_with_session() {
    let incoming = decode_incoming(
        r#"{"method":"Page.loadEventFired","params":{"timestamp":1},"sessionId":"S9"}"#,
    )
    .unwrap();
    assert_eq!(
        incoming,
        Incoming::Event {
            method: "Page.loadEventFired".to_string(),
            session_id: Some("S9".to_string()),
            params: json!({"timestamp": 1}),
        }
    );
}

#[test]
fn rejects_garbage() {
    assert!(decode_incoming("nope").is_none());
    assert!(decode_incoming(r#"{"foo":1}"#).is_none());
}

/// 任何一步都不该等到 `COMMAND_TIMEOUT`；超过这个上限就是挂死。
const TEST_GUARD: Duration = Duration::from_secs(5);

/// 内存传输：测试持有另一端，扮演浏览器。
struct MemoryTransport(TransportChannels);

impl CdpTransport for MemoryTransport {
    fn open(self) -> TransportChannels {
        self.0
    }
}

struct FakeBrowser {
    /// 客户端发出的请求。
    requests: mpsc::UnboundedReceiver<String>,
    /// 发给客户端的消息；drop 即「管道关闭」。
    replies: Option<mpsc::UnboundedSender<String>>,
}

impl FakeBrowser {
    async fn next_request(&mut self) -> Value {
        let text = tokio::time::timeout(TEST_GUARD, self.requests.recv())
            .await
            .expect("client should have sent a request")
            .expect("request channel open");
        serde_json::from_str(&text).unwrap()
    }

    fn reply(&self, body: Value) {
        self.replies
            .as_ref()
            .unwrap()
            .send(body.to_string())
            .unwrap();
    }
}

fn connected() -> (Arc<CdpClient>, FakeBrowser) {
    let (outgoing, requests) = mpsc::unbounded_channel();
    let (replies, incoming) = mpsc::unbounded_channel();
    let client = CdpClient::new(MemoryTransport(TransportChannels { outgoing, incoming }));
    (
        Arc::new(client),
        FakeBrowser {
            requests,
            replies: Some(replies),
        },
    )
}

fn spawn_send(
    client: &Arc<CdpClient>,
    method: &'static str,
    session: Option<&'static str>,
) -> tokio::task::JoinHandle<Result<Value, AgentBrowserError>> {
    let client = client.clone();
    tokio::spawn(async move { client.send(method, json!({}), session).await })
}

async fn settle<T>(handle: tokio::task::JoinHandle<T>) -> T {
    tokio::time::timeout(TEST_GUARD, handle)
        .await
        .expect("request must resolve without waiting for COMMAND_TIMEOUT")
        .unwrap()
}

#[tokio::test]
async fn responses_are_matched_by_id_even_out_of_order() {
    let (client, mut browser) = connected();
    let first = spawn_send(&client, "Browser.getVersion", None);
    let a = browser.next_request().await;
    let second = spawn_send(&client, "Target.getTargets", Some("S1"));
    let b = browser.next_request().await;
    assert_ne!(a["id"], b["id"]);
    assert_eq!(b["sessionId"], "S1");

    browser.reply(json!({ "id": b["id"], "result": { "which": "second" } }));
    browser.reply(json!({ "id": a["id"], "result": { "which": "first" } }));
    assert_eq!(settle(first).await.unwrap()["which"], "first");
    assert_eq!(settle(second).await.unwrap()["which"], "second");
}

#[tokio::test]
async fn error_responses_fail_only_their_own_command() {
    let (client, mut browser) = connected();
    let failing = spawn_send(&client, "Page.navigate", Some("S1"));
    let req = browser.next_request().await;
    browser.reply(json!({ "id": 999, "result": {} }));
    browser.reply(json!({ "id": req["id"], "error": { "message": "boom" } }));
    let err = settle(failing).await.unwrap_err().to_string();
    assert!(
        err.contains("Page.navigate") && err.contains("boom"),
        "{err}"
    );
    assert!(!client.is_closed(), "a protocol error is not a disconnect");
}

#[tokio::test]
async fn events_are_broadcast_with_their_session() {
    let (client, browser) = connected();
    let mut rx = client.subscribe();
    browser.reply(json!({ "method": "Page.loadEventFired", "params": {}, "sessionId": "S2" }));
    let event =
        CdpClient::wait_for_event(&mut rx, TEST_GUARD, |e| e.method == "Page.loadEventFired")
            .await
            .expect("event delivered");
    assert_eq!(event.session_id.as_deref(), Some("S2"));
}

#[tokio::test]
async fn guard_events_keep_params_and_go_to_the_unbounded_channel() {
    let (client, browser) = connected();
    let mut guard = client.take_guard_events().expect("first take");
    assert!(client.take_guard_events().is_none(), "only one consumer");
    browser.reply(json!({ "method": "Page.loadEventFired", "params": {} }));
    browser.reply(json!({
        "method": "Fetch.requestPaused",
        "params": { "requestId": "R1" },
        "sessionId": "S3",
    }));
    let event = tokio::time::timeout(TEST_GUARD, guard.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event.method, "Fetch.requestPaused");
    assert_eq!(event.session_id.as_deref(), Some("S3"));
    assert_eq!(event.params["requestId"], "R1");
}

#[tokio::test]
async fn closing_the_pipe_fails_every_pending_command() {
    let (client, mut browser) = connected();
    let pending: Vec<_> = [
        "Browser.getVersion",
        "Target.getTargets",
        "Storage.getCookies",
    ]
    .into_iter()
    .map(|method| spawn_send(&client, method, None))
    .collect();
    for _ in 0..pending.len() {
        browser.next_request().await;
    }
    browser.replies = None;
    for handle in pending {
        let err = settle(handle).await.unwrap_err().to_string();
        assert!(err.contains(CLOSED_MESSAGE), "{err}");
    }
    assert!(client.is_closed());
    let after = client.send("Browser.getVersion", json!({}), None).await;
    assert!(
        after.is_err(),
        "sending on a closed connection must fail fast"
    );
}

#[tokio::test]
async fn mark_closed_fails_pending_commands_without_waiting_for_eof() {
    // Edge 进程已退出、但管道某端被别的进程继承着迟迟不 EOF：靠退出看门信号兜底。
    let (client, mut browser) = connected();
    let pending = spawn_send(&client, "Runtime.evaluate", Some("S1"));
    browser.next_request().await;
    client.mark_closed();
    assert!(settle(pending).await.is_err());
    assert!(client.is_closed());
}

#[tokio::test]
async fn a_dropped_writer_side_fails_sends_immediately() {
    let (client, browser) = connected();
    drop(browser);
    let outcome = tokio::time::timeout(
        TEST_GUARD,
        client.send("Browser.getVersion", json!({}), None),
    )
    .await
    .expect("must not wait for COMMAND_TIMEOUT");
    assert!(outcome.is_err());
}
