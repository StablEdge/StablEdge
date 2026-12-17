//! 守卫与 CDP 的交互：用内存传输扮演浏览器，逐条核对守卫发出的命令。

use super::paused::command_for;
use super::*;
use crate::agent_browser::edge::transport::{CdpTransport, TransportChannels};
use crate::agent_browser::file_access::codes::FETCH_DENY_REASON;
use crate::agent_browser::file_access::test_judge::{RootJudge, PROTECTED_NAME};
use crate::agent_browser::file_access::verdict::FileVerdict;
use base64::Engine;
use std::time::Duration;

/// 任何一步都不该等到命令超时；超过这个上限就是挂死。
pub(super) const TEST_GUARD: Duration = Duration::from_secs(5);
/// 断言「不该再有命令」时观察的时长。
pub(super) const QUIET_WINDOW: Duration = Duration::from_millis(200);
pub(super) const THREAD: &str = "thread-guard";

struct MemoryTransport(TransportChannels);

impl CdpTransport for MemoryTransport {
    fn open(self) -> TransportChannels {
        self.0
    }
}

pub(super) struct FakeBrowser {
    requests: mpsc::UnboundedReceiver<String>,
    replies: mpsc::UnboundedSender<String>,
}

impl FakeBrowser {
    async fn next_request(&mut self) -> Value {
        let text = tokio::time::timeout(TEST_GUARD, self.requests.recv())
            .await
            .expect("guard should have sent a command")
            .expect("request channel open");
        serde_json::from_str(&text).unwrap()
    }

    /// 取下一条命令，核对方法与会话后回 `result`。
    pub(super) async fn expect_reply(
        &mut self,
        method: &str,
        session: Option<&str>,
        result: Value,
    ) -> Value {
        let request = self.next_request().await;
        assert_eq!(request["method"], method, "{request}");
        assert_eq!(request["sessionId"].as_str(), session, "{request}");
        self.send(json!({ "id": request["id"], "result": result }));
        request
    }

    /// 取下一条命令，核对方法与会话后回成功。
    pub(super) async fn expect_ok(&mut self, method: &str, session: Option<&str>) -> Value {
        self.expect_reply(method, session, json!({})).await
    }

    pub(super) async fn expect_error(&mut self, method: &str) -> Value {
        let request = self.next_request().await;
        assert_eq!(request["method"], method, "{request}");
        self.send(json!({ "id": request["id"], "error": { "message": "boom" } }));
        request
    }

    pub(super) async fn expect_quiet(&mut self) {
        let next = tokio::time::timeout(QUIET_WINDOW, self.requests.recv()).await;
        assert!(next.is_err(), "unexpected command: {next:?}");
    }

    fn send(&self, body: Value) {
        self.replies.send(body.to_string()).unwrap();
    }

    pub(super) fn attach(&self, session: &str, target: &str, kind: &str, waiting: bool) {
        self.send(json!({
            "method": EVENT_ATTACHED,
            "params": {
                "sessionId": session,
                "targetInfo": { "targetId": target, "type": kind },
                "waitingForDebugger": waiting,
            },
        }));
    }

    fn pause(&self, session: &str, request_id: &str, url: &str) {
        self.send(json!({
            "method": EVENT_REQUEST_PAUSED,
            "sessionId": session,
            "params": {
                "requestId": request_id,
                "request": { "url": url },
                "resourceType": "Document",
            },
        }));
    }
}

pub(super) fn connected() -> (Arc<CdpClient>, FakeBrowser) {
    let (outgoing, requests) = mpsc::unbounded_channel();
    let (replies, incoming) = mpsc::unbounded_channel();
    let client = CdpClient::new(MemoryTransport(TransportChannels { outgoing, incoming }));
    (Arc::new(client), FakeBrowser { requests, replies })
}

pub(super) fn deny_all_judge() -> SharedFileJudge {
    crate::agent_browser::file_access::deny_all()
}

/// 启动守卫并应答浏览器级自动附加、下载禁用；没有启动前已存在的 target。
async fn started(judge: SharedFileJudge) -> (FileGuard, Arc<CdpClient>, FakeBrowser) {
    let (cdp, mut browser) = connected();
    let start = tokio::spawn({
        let cdp = cdp.clone();
        async move { FileGuard::start(cdp, THREAD, judge).await }
    });
    let request = browser.expect_ok("Target.setAutoAttach", None).await;
    assert_eq!(request["params"]["autoAttach"], true);
    assert_eq!(request["params"]["waitForDebuggerOnStart"], true);
    assert_eq!(request["params"]["flatten"], true);
    browser.expect_ok("Browser.setDownloadBehavior", None).await;
    browser
        .expect_reply("Target.getTargets", None, json!({ "targetInfos": [] }))
        .await;
    let guard = tokio::time::timeout(TEST_GUARD, start)
        .await
        .unwrap()
        .unwrap()
        .expect("guard starts");
    (guard, cdp, browser)
}

async fn armed(guard: &FileGuard, target: &str) -> BackendResult<String> {
    tokio::time::timeout(TEST_GUARD, guard.wait_armed(target))
        .await
        .expect("wait_armed must resolve")
}

// ── 启动 ────────────────────────────────────────────────────

#[tokio::test]
async fn start_fails_closed_when_browser_auto_attach_fails() {
    let (cdp, mut browser) = connected();
    let start = tokio::spawn({
        let cdp = cdp.clone();
        async move { FileGuard::start(cdp, THREAD, deny_all_judge()).await }
    });
    browser.expect_error("Target.setAutoAttach").await;
    let err = tokio::time::timeout(TEST_GUARD, start)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err()
        .to_string();
    assert!(err.contains(ERROR_FILE_GUARD_UNAVAILABLE), "{err}");
}

#[tokio::test]
async fn start_fails_when_the_event_channel_is_already_taken() {
    let (cdp, mut browser) = connected();
    let _stolen = cdp.take_guard_events().unwrap();
    // `cdp` 留到观察期末：最后一个引用一丢命令通道就关，`recv` 回 `None` 会被误判成发了命令。
    let err = FileGuard::start(cdp.clone(), THREAD, deny_all_judge())
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains(ERROR_FILE_GUARD_UNAVAILABLE), "{err}");
    browser.expect_quiet().await;
}

// ── 附加 ────────────────────────────────────────────────────

#[tokio::test]
async fn new_page_is_released_only_after_fetch_is_armed() {
    let (guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.attach("S1", "T1", "page", true);
    let fetch = browser.expect_ok("Fetch.enable", Some("S1")).await;
    let pattern = &fetch["params"]["patterns"][0];
    assert_eq!(pattern["urlPattern"], FETCH_FILE_URL_PATTERN);
    assert_eq!(pattern["requestStage"], FETCH_REQUEST_STAGE);
    let nested = browser.expect_ok("Target.setAutoAttach", Some("S1")).await;
    assert_eq!(nested["params"]["waitForDebuggerOnStart"], true);
    browser
        .expect_ok("Runtime.runIfWaitingForDebugger", Some("S1"))
        .await;
    assert_eq!(armed(&guard, "T1").await.unwrap(), "S1");
}

#[tokio::test]
async fn oopif_targets_are_armed_recursively() {
    let (guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.attach("S7", "F1", "iframe", true);
    browser.expect_ok("Fetch.enable", Some("S7")).await;
    browser.expect_ok("Target.setAutoAttach", Some("S7")).await;
    browser
        .expect_ok("Runtime.runIfWaitingForDebugger", Some("S7"))
        .await;
    assert_eq!(armed(&guard, "F1").await.unwrap(), "S7");
}

#[tokio::test]
async fn running_worker_gets_fetch_without_release_or_nested_attach() {
    let (guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.attach("S2", "W1", "worker", false);
    browser.expect_ok("Fetch.enable", Some("S2")).await;
    assert_eq!(armed(&guard, "W1").await.unwrap(), "S2");
    browser.expect_quiet().await;
}

#[tokio::test]
async fn fetch_failure_closes_the_target_and_never_releases_it() {
    let (guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.attach("S3", "T3", "page", true);
    browser.expect_error("Fetch.enable").await;
    let close = browser.expect_ok("Target.closeTarget", None).await;
    assert_eq!(close["params"]["targetId"], "T3");
    let err = armed(&guard, "T3").await.unwrap_err().to_string();
    assert!(err.contains(ERROR_FILE_GUARD_NOT_ARMED), "{err}");
    browser.expect_quiet().await;
}

#[tokio::test]
async fn malformed_attach_event_leaves_the_target_paused() {
    let (_guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.send(json!({ "method": EVENT_ATTACHED, "params": { "sessionId": "S4" } }));
    browser.expect_quiet().await;
}

#[test]
fn detach_forgets_by_target_or_session() {
    let table = ArmTable::default();
    table.mark("T1", ArmState::Armed("S1".into()));
    table.mark("T2", ArmState::Armed("S2".into()));
    table.mark("T3", ArmState::Failed);
    table.forget(Some("T1"), None);
    table.forget(None, Some("S2"));
    assert_eq!(table.get("T1"), None);
    assert_eq!(table.get("T2"), None);
    assert_eq!(table.get("T3"), Some(ArmState::Failed));
}

// ── 请求裁决 ────────────────────────────────────────────────

struct Workspace {
    _dir: tempfile::TempDir,
    _outside: tempfile::TempDir,
    root: std::path::PathBuf,
    outside_file: std::path::PathBuf,
}

fn workspace() -> Workspace {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join("page.html"), "<p>ok</p>").unwrap();
    std::fs::create_dir(root.join(PROTECTED_NAME)).unwrap();
    let outside_file = outside.path().join("probe.txt");
    std::fs::write(&outside_file, "outside").unwrap();
    Workspace {
        _dir: dir,
        _outside: outside,
        root,
        outside_file,
    }
}

fn url_of(path: &std::path::Path) -> String {
    ::url::Url::from_file_path(path).unwrap().to_string()
}

#[tokio::test]
async fn paused_requests_are_continued_fulfilled_or_failed() {
    let ws = workspace();
    let judge: SharedFileJudge = Arc::new(RootJudge::new(&ws.root));
    let (_guard, _cdp, mut browser) = started(judge).await;

    browser.pause("S1", "R1", &url_of(&ws.outside_file));
    let denied = browser.expect_ok("Fetch.failRequest", Some("S1")).await;
    assert_eq!(denied["params"]["requestId"], "R1");
    assert_eq!(denied["params"]["errorReason"], FETCH_DENY_REASON);

    browser.pause("S1", "R2", &url_of(&ws.root.join("page.html")));
    let allowed = browser.expect_ok("Fetch.continueRequest", Some("S1")).await;
    assert_eq!(allowed["params"]["requestId"], "R2");

    browser.pause("S1", "R3", &url_of(&ws.root));
    let index = browser.expect_ok("Fetch.fulfillRequest", Some("S1")).await;
    assert_eq!(index["params"]["responseCode"], 200);
    let body = base64::engine::general_purpose::STANDARD
        .decode(index["params"]["body"].as_str().unwrap())
        .unwrap();
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("page.html"), "{html}");
    assert!(!html.contains(PROTECTED_NAME), "{html}");
}

#[tokio::test]
async fn failed_continue_is_followed_by_a_deny() {
    let ws = workspace();
    let judge: SharedFileJudge = Arc::new(RootJudge::new(&ws.root));
    let (_guard, _cdp, mut browser) = started(judge).await;
    browser.pause("S1", "R9", &url_of(&ws.root.join("page.html")));
    browser.expect_error("Fetch.continueRequest").await;
    let fallback = browser.expect_ok("Fetch.failRequest", Some("S1")).await;
    assert_eq!(fallback["params"]["requestId"], "R9");
}

#[tokio::test]
async fn deny_all_judge_fails_every_request() {
    let ws = workspace();
    let (_guard, _cdp, mut browser) = started(deny_all_judge()).await;
    browser.pause("S1", "R5", &url_of(&ws.root.join("page.html")));
    browser.expect_ok("Fetch.failRequest", Some("S1")).await;
}

#[test]
fn command_for_maps_every_verdict() {
    assert_eq!(
        command_for("R", &FileVerdict::Allow),
        ("Fetch.continueRequest", json!({ "requestId": "R" }))
    );
    let (method, params) = command_for("R", &FileVerdict::Deny("x".into()));
    assert_eq!(method, "Fetch.failRequest");
    assert_eq!(params["errorReason"], FETCH_DENY_REASON);
    let (method, params) = command_for("R", &FileVerdict::Index("<p>hi</p>".into()));
    assert_eq!(method, "Fetch.fulfillRequest");
    assert_eq!(params["responseHeaders"][0]["name"], "Content-Type");
    assert_eq!(
        params["body"],
        base64::engine::general_purpose::STANDARD.encode("<p>hi</p>")
    );
}
