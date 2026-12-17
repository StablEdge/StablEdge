//! 远程（Streamable HTTP）冒烟（`#[ignore]`，需要本机 Python）：双代握手、列工具、调用、
//! SSE 进度、取消、会话 404 后重建、401 → `LOCAL_MCP_AUTH_REQUIRED`、凭据不进日志与错误。
//!
//! 夹具是 `src-tauri/tests/fixtures/mcp_http_smoke_server.py`（只用标准库，绑 127.0.0.1 随机端口），
//! 它把收到的每条消息（方法、是否带会话、请求头**名**、鉴权判定）写进 JSON Lines 日志供断言。
//! 全程走 [`McpService`] 的导入 / 设置页 / 网关入口；辅助函数在 [`super::smoke_http_support`]。
//!
//! 运行方式（PowerShell，在 `stabledge_desktop/` 下）：
//! ```text
//! $env:SE_MCP_SMOKE_PYTHON='<python.exe>'; node scripts/run-cargo.mjs test --manifest-path src-tauri/Cargo.toml --lib mcp::smoke_http -- --ignored --nocapture
//! ```
//! 完全未设置 `SE_MCP_SMOKE_PYTHON` 时各用例打印原因后直接返回；设置了但路径不是文件时 panic
//! （不让指错路径的 `--ignored` 运行静默全绿）。用例会写系统钥匙串
//! （测试专用 service 名），结束时删除服务器连同其密钥。
//!
//! [`McpService`]: super::service::McpService

use super::codes::{LOCAL_MCP_AUTH_REQUIRED, LOCAL_MCP_CANCELLED};
use super::constants_remote::{
    DANGER_REMOTE_HTTP_LOOPBACK, DANGER_REMOTE_NON_443, DANGER_REMOTE_NO_PROXY,
};
use super::constants_text::CHOICE_ONCE;
use super::gateway_types::{CancelRequest, ProgressRequest};
use super::smoke_http_support::{
    setup_http, FixtureOptions, HttpSmoke, CUSTOM_HEADER, CUSTOM_HEADER_VALUE, TOKEN,
};
use super::smoke_support::{
    approval_id, call, call_with_choice, log_entries, logged, request, smoke_python, wait_until,
    WAIT_TIMEOUT,
};
use super::types::McpServerStatus;
use rmcp::model::ProtocolVersion;
use serde_json::{json, Value};

const FIXTURE_SERVER_NAME: &str = "se-http-smoke";
const TOOL_COUNT: u32 = 3;
const SLOW_SECONDS: u32 = 30;
/// 夹具 slow 工具每 0.2 秒一个 tick，进度的 total 是 tick 总数。
const SLOW_TICKS_PER_SECOND: u32 = 5;
const HEADER_AUTHORIZATION: &str = "authorization";
const SECRET_KEY_AUTHORIZATION: &str = "header:authorization";

const AUTHED: FixtureOptions = FixtureOptions {
    require_token: true,
    ..FixtureOptions::STREAMABLE
};

fn methods(s: &HttpSmoke) -> Vec<String> {
    log_entries(&s.fixture.log)
        .iter()
        .filter_map(|e| e["method"].as_str().map(str::to_owned))
        .collect()
}

/// 握手顺序：先探 `server/discover`，被拒后回退 `initialize`（请求的是最后一个仍有 initialize 的版本）。
fn assert_two_generation_handshake(s: &HttpSmoke) {
    let methods = methods(s);
    let discover = methods.iter().position(|m| m == "server/discover");
    let initialize = methods.iter().position(|m| m == "initialize");
    assert!(
        discover.is_some() && discover < initialize,
        "handshake order: {methods:?}"
    );
    assert!(methods.iter().any(|m| m == "notifications/initialized"));
    let init = log_entries(&s.fixture.log)
        .into_iter()
        .find(|e| e["method"] == "initialize");
    assert_eq!(
        init.map_or(Value::Null, |e| e["params"]["protocolVersion"].clone()),
        json!(ProtocolVersion::LATEST_WITH_INITIALIZE.as_str()),
    );
}

async fn connect_ok(s: &HttpSmoke) {
    let test = s.service.test_connection(s.server_id.clone()).await;
    assert!(test.ok, "test connection failed: {:?}", test.error);
    assert_eq!(test.tool_count, TOOL_COUNT);
    assert_eq!(
        test.server_info.and_then(|i| i.name).as_deref(),
        Some(FIXTURE_SERVER_NAME)
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_http_import_trust_connect_and_list() {
    let Some(python) = smoke_python() else { return };
    let s = setup_http(&python, &AUTHED, Some(TOKEN)).await;

    // 导入后配置里只留引用，明文进钥匙串；确认卡列头名、标出回环 / 非 443 / 不走代理。
    let record = &s.before_trust.record.draft;
    assert!(record
        .headers
        .values()
        .all(|v| v.starts_with("${secret:") && !v.contains(TOKEN)));
    let secrets = &s.before_trust.secrets;
    assert!(
        secrets
            .iter()
            .any(|st| st.key == SECRET_KEY_AUTHORIZATION && st.set),
        "{secrets:?}"
    );
    let card = &s.before_trust.trust_card;
    assert_eq!(card.url.as_deref(), Some(s.fixture.url.as_str()));
    assert!(card.resolved_command.is_none());
    let kinds: Vec<&str> = card.dangers.iter().map(|d| d.kind.as_str()).collect();
    for kind in [
        DANGER_REMOTE_HTTP_LOOPBACK,
        DANGER_REMOTE_NON_443,
        DANGER_REMOTE_NO_PROXY,
    ] {
        assert!(kinds.contains(&kind), "{kinds:?}");
    }

    connect_ok(&s).await;
    assert_two_generation_handshake(&s);
    let detail = s
        .service
        .get_server(s.server_id.clone())
        .await
        .expect("detail");
    assert_eq!(detail.summary.status, McpServerStatus::Ready);
    let tools = s
        .service
        .list_tools(s.server_id.clone(), false)
        .await
        .expect("tools");
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["echo", "expire_session", "slow"]);

    // 每个请求都带上了 Bearer 与自定义头（夹具只记头名和判定）。
    let entries = log_entries(&s.fixture.log);
    let posts: Vec<&Value> = entries.iter().filter(|e| e["method"].is_string()).collect();
    assert!(!posts.is_empty());
    for entry in &posts {
        assert_eq!(entry["auth"], "ok", "{entry}");
        let headers = entry["headers"].as_array().expect("header names");
        assert!(headers.contains(&json!(HEADER_AUTHORIZATION)), "{entry}");
        assert!(
            headers.contains(&json!(CUSTOM_HEADER.to_ascii_lowercase())),
            "{entry}"
        );
    }
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_http_discover_rejected_with_plain_400_still_falls_back() {
    let Some(python) = smoke_python() else { return };
    let options = FixtureOptions {
        discover_http400: true,
        ..FixtureOptions::STREAMABLE
    };
    let s = setup_http(&python, &options, None).await;
    connect_ok(&s).await;
    assert_two_generation_handshake(&s);
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_http_echo_and_session_expiry_recovers() {
    let Some(python) = smoke_python() else { return };
    let s = setup_http(&python, &AUTHED, Some(TOKEN)).await;
    connect_ok(&s).await;
    let args = json!({"text": "hello http"});
    let echo = call_with_choice(&s.service, "echo-1", "echo", args.clone(), CHOICE_ONCE).await;
    assert_eq!(echo["status"], "ok", "{echo}");
    assert_eq!(
        echo["content"],
        json!([{"type": "text", "text": "hello http"}])
    );
    assert_eq!(echo["structured"], json!({"echo": args}));

    let expired = call_with_choice(
        &s.service,
        "expire-1",
        "expire_session",
        json!({}),
        CHOICE_ONCE,
    )
    .await;
    assert_eq!(expired["status"], "ok", "{expired}");
    // 下一次请求收到 404，rmcp 重新 initialize 后重发，调用照常成功。
    let after = call_with_choice(
        &s.service,
        "echo-2",
        "echo",
        json!({"text": "again"}),
        CHOICE_ONCE,
    )
    .await;
    assert_eq!(after["status"], "ok", "{after}");
    assert!(logged(&s.fixture.log, "event", "session_expired_404"));
    let inits = methods(&s).iter().filter(|m| *m == "initialize").count();
    assert!(inits >= 2, "session must be re-initialized: {inits}");
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_http_slow_progress_and_cancel() {
    let Some(python) = smoke_python() else { return };
    let s = setup_http(&python, &AUTHED, Some(TOKEN)).await;
    connect_ok(&s).await;
    let args = json!({"seconds": SLOW_SECONDS});
    let id = approval_id(&s.service, "slow-1", "slow", &args).await;
    let service = s.service.clone();
    let running = tokio::spawn(async move {
        call(
            &service,
            request("slow-1", "slow", args, Some((id.as_str(), CHOICE_ONCE))),
        )
        .await
    });
    let log = s.fixture.log.clone();
    wait_until("slow to start on the server", || {
        logged(&log, "event", "slow_started")
    })
    .await;
    // 进度经 SSE 送达，宿主按 progressToken 记到这次调用上。
    let poll: ProgressRequest = serde_json::from_value(json!({"call_id": "slow-1"})).unwrap();
    wait_until("progress recorded for the call", || {
        s.service.progress(&poll).update.is_some()
    })
    .await;
    let update = s.service.progress(&poll).update.expect("progress update");
    assert_eq!(
        update.total,
        Some(f64::from(SLOW_SECONDS * SLOW_TICKS_PER_SECOND))
    );

    let cancel: CancelRequest =
        serde_json::from_value(json!({"call_id": "slow-1", "reason": "smoke"})).unwrap();
    assert!(s.service.cancel(&cancel).cancelled);
    let result = tokio::time::timeout(WAIT_TIMEOUT, running)
        .await
        .expect("cancel returns")
        .expect("join");
    assert_eq!(result["status"], "error", "{result}");
    assert_eq!(result["error_code"], LOCAL_MCP_CANCELLED);
    wait_until("notifications/cancelled at the server", || {
        logged(&log, "method", "notifications/cancelled")
    })
    .await;
    wait_until("server-side slow stops", || {
        logged(&log, "event", "slow_cancelled") || logged(&log, "event", "slow_stream_closed")
    })
    .await;
    assert!(!logged(&log, "event", "slow_finished"));

    let echo = call_with_choice(
        &s.service,
        "echo-after-cancel",
        "echo",
        json!({"text": "x"}),
        CHOICE_ONCE,
    )
    .await;
    assert_eq!(echo["status"], "ok", "{echo}");
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_http_missing_token_is_auth_required_and_nothing_leaks() {
    let Some(python) = smoke_python() else { return };
    // 服务器要 token，但配置里没有 Authorization：握手收到 401 + WWW-Authenticate。
    let s = setup_http(&python, &AUTHED, None).await;
    let test = s.service.test_connection(s.server_id.clone()).await;
    assert!(!test.ok);
    let error = test.error.expect("auth error");
    assert_eq!(error.code, LOCAL_MCP_AUTH_REQUIRED, "{error:?}");
    assert!(logged(&s.fixture.log, "auth", "missing"));

    // 自定义头的值（同样在钥匙串里）不出现在错误、服务器事件日志、详情里。
    let logs = s.service.logs(s.server_id.clone()).await.expect("logs");
    let detail = s
        .service
        .get_server(s.server_id.clone())
        .await
        .expect("detail");
    let haystack = format!(
        "{} {} {}",
        error.message,
        serde_json::to_string(&logs).expect("logs json"),
        serde_json::to_string(&detail).expect("detail json"),
    );
    for secret in [TOKEN, CUSTOM_HEADER_VALUE] {
        assert!(!haystack.contains(secret), "{secret} leaked");
    }
    let raw_fixture_log = std::fs::read_to_string(&s.fixture.log).unwrap_or_default();
    assert!(!raw_fixture_log.contains(CUSTOM_HEADER_VALUE));
    s.finish().await;
}
