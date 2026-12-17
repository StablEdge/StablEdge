//! 远程旧 HTTP+SSE（协议 2024-11-05）冒烟（`#[ignore]`，需要本机 Python）：显式 `sse` 连接并列工具、
//! 调用 echo、`http` 自动回退到 SSE（只记一条传输事件、不改配置）、endpoint 跨源被拒。
//!
//! 夹具与 [`super::smoke_http_tests`] 共用 `src-tauri/tests/fixtures/mcp_http_smoke_server.py`，
//! 加 `--legacy-sse`（及 `--endpoint-cross-origin`）启动。运行方式（PowerShell，在 `stabledge_desktop/` 下）：
//! ```text
//! $env:SE_MCP_SMOKE_PYTHON='<python.exe>'; node scripts/run-cargo.mjs test --manifest-path src-tauri/Cargo.toml --lib mcp::smoke_sse -- --ignored --nocapture
//! ```
//! 完全未设置 `SE_MCP_SMOKE_PYTHON` 时各用例打印原因后直接返回；设置了但路径不是文件时 panic。

use super::codes::LOCAL_MCP_URL_BLOCKED;
use super::constants_approval::LOG_EVENT_TRANSPORT;
use super::constants_text::CHOICE_ONCE;
use super::smoke_http_support::{
    setup_remote, FixtureOptions, HttpSmoke, CUSTOM_HEADER, TOKEN, TRANSPORT_HTTP, TRANSPORT_SSE,
};
use super::smoke_support::{call_with_choice, log_entries, logged, smoke_python};
use serde_json::{json, Value};

const FIXTURE_SERVER_NAME: &str = "se-http-smoke";
const TOOL_COUNT: u32 = 3;
const LEGACY_PROTOCOL: &str = "2024-11-05";
const HEADER_AUTHORIZATION: &str = "authorization";
const FALLBACK_MARKER: &str = "HTTP+SSE";

const LEGACY: FixtureOptions = FixtureOptions {
    require_token: true,
    legacy_sse: true,
    ..FixtureOptions::STREAMABLE
};

/// 旧传输上收到的 POST（夹具标 `transport: "sse"`）。
fn legacy_posts(s: &HttpSmoke) -> Vec<Value> {
    log_entries(&s.fixture.log)
        .into_iter()
        .filter(|e| e["transport"] == "sse")
        .collect()
}

async fn connect_ok(s: &HttpSmoke) {
    let test = s.service.test_connection(s.server_id.clone()).await;
    assert!(test.ok, "test connection failed: {:?}", test.error);
    assert_eq!(test.tool_count, TOOL_COUNT);
    assert_eq!(test.protocol_version.as_deref(), Some(LEGACY_PROTOCOL));
    assert_eq!(
        test.server_info.and_then(|i| i.name).as_deref(),
        Some(FIXTURE_SERVER_NAME)
    );
}

/// 旧握手：直接 `initialize`（请求 2024-11-05），不发 `server/discover`；GET 与每个 POST 都带凭据头。
fn assert_legacy_handshake(s: &HttpSmoke) {
    let posts = legacy_posts(s);
    let methods: Vec<&str> = posts.iter().filter_map(|e| e["method"].as_str()).collect();
    assert_eq!(methods.first(), Some(&"initialize"), "{methods:?}");
    assert!(methods.contains(&"notifications/initialized"));
    assert!(!methods.contains(&"server/discover"));
    assert_eq!(posts[0]["params"]["protocolVersion"], LEGACY_PROTOCOL);
    let custom = CUSTOM_HEADER.to_ascii_lowercase();
    for entry in &posts {
        assert_eq!(entry["auth"], "ok", "{entry}");
        let headers = entry["headers"].as_array().expect("header names");
        assert!(headers.iter().any(|h| h == HEADER_AUTHORIZATION));
        assert!(headers.iter().any(|h| *h == custom), "{entry}");
    }
    assert!(logged(&s.fixture.log, "event", "sse_opened"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_sse_explicit_transport_connects_and_lists() {
    let Some(python) = smoke_python() else { return };
    let s = setup_remote(&python, &LEGACY, Some(TOKEN), TRANSPORT_SSE).await;
    assert_eq!(s.before_trust.trust_card.transport, TRANSPORT_SSE);
    connect_ok(&s).await;
    assert_legacy_handshake(&s);
    assert!(!logged(&s.fixture.log, "event", "streamable_post_rejected"));
    let tools = s
        .service
        .list_tools(s.server_id.clone(), false)
        .await
        .expect("tools");
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["echo", "expire_session", "slow"]);
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_sse_echo_round_trips_over_the_event_stream() {
    let Some(python) = smoke_python() else { return };
    let s = setup_remote(&python, &LEGACY, Some(TOKEN), TRANSPORT_SSE).await;
    connect_ok(&s).await;
    let args = json!({"text": "hello sse"});
    let echo = call_with_choice(&s.service, "sse-echo-1", "echo", args.clone(), CHOICE_ONCE).await;
    assert_eq!(echo["status"], "ok", "{echo}");
    assert_eq!(
        echo["content"],
        json!([{"type": "text", "text": "hello sse"}])
    );
    assert_eq!(echo["structured"], json!({"echo": args}));
    assert!(legacy_posts(&s).iter().any(|e| e["method"] == "tools/call"));
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_sse_http_config_falls_back_for_this_connection() {
    let Some(python) = smoke_python() else { return };
    let s = setup_remote(&python, &LEGACY, Some(TOKEN), TRANSPORT_HTTP).await;
    let fingerprint = s.before_trust.trust_card.fingerprint.clone();
    connect_ok(&s).await;
    assert!(logged(&s.fixture.log, "event", "streamable_post_rejected"));
    assert_legacy_handshake(&s);

    // 连接事件里只有一条回退记录，地址不带查询参数；配置与指纹不变（不用重新确认）。
    let logs = s.service.logs(s.server_id.clone()).await.expect("logs");
    let fallbacks: Vec<&str> = logs
        .events
        .iter()
        .filter(|e| e.kind == LOG_EVENT_TRANSPORT)
        .map(|e| e.message.as_str())
        .collect();
    assert_eq!(fallbacks.len(), 1, "{fallbacks:?}");
    assert!(fallbacks[0].contains(FALLBACK_MARKER));
    assert!(!fallbacks[0].contains('?'));
    let detail = s
        .service
        .get_server(s.server_id.clone())
        .await
        .expect("detail");
    assert_eq!(detail.record.draft.transport, TRANSPORT_HTTP);
    assert_eq!(detail.trust_card.fingerprint, fingerprint);
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_sse_cross_origin_endpoint_is_refused() {
    let Some(python) = smoke_python() else { return };
    let options = FixtureOptions {
        endpoint_cross_origin: true,
        ..LEGACY
    };
    let s = setup_remote(&python, &options, Some(TOKEN), TRANSPORT_SSE).await;
    let test = s.service.test_connection(s.server_id.clone()).await;
    assert!(!test.ok);
    let error = test.error.expect("endpoint error");
    assert_eq!(error.code, LOCAL_MCP_URL_BLOCKED, "{error:?}");
    assert!(!error.message.contains("localhost"), "{}", error.message);
    // 没有任何消息发到被拒的 endpoint。
    assert!(legacy_posts(&s).is_empty());
    s.finish().await;
}
