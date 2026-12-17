//! 真实子进程冒烟（`#[ignore]`，需要本机 Python）：启动 → 握手 → 列工具 → 调用 → 取消 →
//! 定义变更后重新确认 → 停用并确认子进程与孙进程都已退出；另测环境变量白名单。
//!
//! 夹具是 `src-tauri/tests/fixtures/mcp_smoke_server.py`（只用标准库，手写 JSON-RPC），
//! 它把收到的每条消息写进 `--log` 指定的 JSON Lines 文件供断言。全程走 [`McpService`]
//! 的设置页 / 网关入口，不直接碰 rmcp；辅助函数在 [`super::smoke_support`]。
//!
//! 运行方式（PowerShell，在 `stabledge_desktop/` 下）：
//! ```text
//! $env:SE_MCP_SMOKE_PYTHON='<python.exe>'; node scripts/run-cargo.mjs test --manifest-path src-tauri/Cargo.toml --lib mcp::smoke -- --ignored --nocapture
//! ```
//! 完全未设置 `SE_MCP_SMOKE_PYTHON` 时各用例打印原因后直接返回；设置了但路径不是文件时 panic
//! （不让指错路径的 `--ignored` 运行静默全绿）。可指向 venv 的 `Scripts\python.exe` 启动器：
//! 宿主挂起创建、收进 Job 后才恢复（见 `client/spawn.rs`），它再起的真解释器必然在 Job 里。
//!
//! [`McpService`]: super::service::McpService

use super::codes::{LOCAL_MCP_CANCELLED, LOCAL_MCP_TOOL_NOT_FOUND};
use super::constants_text::{APP_ENV_PREFIX, CHOICE_ALWAYS_TOOL, CHOICE_ONCE};
use super::gateway_types::{CancelRequest, IndexRequest, ProgressRequest};
use super::smoke_support::{
    approval_id, call, call_with_choice, canonical, log_entries, logged, process_alive, request,
    setup, smoke_python, wait_until, POLL_INTERVAL, SERVER_NAME, WAIT_TIMEOUT,
};
use super::types::{McpServerStatus, McpToolState};
use rmcp::model::ProtocolVersion;
use serde_json::{json, Value};
use std::time::Instant;

const VARIANT_V2: &str = "v2";
const SECRET_ENV: &str = "SE_SMOKE_SECRET";
const ALLOWED_ENV: &str = "PATH";
const FIXTURE_STDERR_MARK: &str = "[smoke] started";
const SLOW_SECONDS: u32 = 30;
/// 夹具 slow 工具每 0.2 秒一个 tick，进度的 total 是 tick 总数。
const SLOW_TICKS_PER_SECOND: u32 = 5;

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_enable_flow_connects_and_lists_tools() {
    let Some(python) = smoke_python() else { return };
    let s = setup(&python).await;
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
    assert_eq!(names, ["echo", "env_names", "slow", "spawn_child"]);
    assert!(tools
        .iter()
        .all(|t| t.state == McpToolState::Accepted && t.enabled));
    assert_eq!(tools[0].canonical_name, canonical("echo"));
    let index = s
        .service
        .index(IndexRequest::default(), false)
        .await
        .expect("index");
    assert!(index
        .servers
        .iter()
        .any(|server| server.name == SERVER_NAME));

    // 双代握手：先探 server/discover，被拒后回退 initialize。
    let methods: Vec<String> = log_entries(&s.log)
        .iter()
        .filter_map(|e| e["method"].as_str().map(str::to_owned))
        .collect();
    let discover = methods.iter().position(|m| m == "server/discover");
    let initialize = methods.iter().position(|m| m == "initialize");
    assert!(
        discover.is_some() && discover < initialize,
        "handshake order: {methods:?}"
    );
    assert!(methods.iter().any(|m| m == "notifications/initialized"));
    let init = log_entries(&s.log)
        .into_iter()
        .find(|e| e["method"] == "initialize");
    // 回退握手请求的是最后一个仍有 initialize 的版本，而不是没有 initialize 的新版本。
    assert_eq!(
        init.map_or(Value::Null, |e| e["params"]["protocolVersion"].clone()),
        json!(ProtocolVersion::LATEST_WITH_INITIALIZE.as_str()),
    );

    // 夹具的日志只走 stderr：宿主的 stderr 环形缓冲里能看到（泵是异步的，轮询等它）。
    let deadline = Instant::now() + WAIT_TIMEOUT;
    loop {
        let logs = s.service.logs(s.server_id.clone()).await.expect("logs");
        if logs
            .stderr
            .iter()
            .any(|line| line.contains(FIXTURE_STDERR_MARK))
        {
            break;
        }
        assert!(Instant::now() < deadline, "stderr ring: {:?}", logs.stderr);
        tokio::time::sleep(POLL_INTERVAL).await;
    }
    s.service.stop_all().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_echo_call_returns_structured_result() {
    let Some(python) = smoke_python() else { return };
    let s = setup(&python).await;
    let args = json!({"text": "hello smoke"});
    let result = call_with_choice(&s.service, "echo-1", "echo", args.clone(), CHOICE_ONCE).await;
    assert_eq!(result["status"], "ok", "{result}");
    assert_eq!(result["is_error"], false);
    assert_eq!(result["truncated"], false);
    assert_eq!(
        result["content"],
        json!([{"type": "text", "text": "hello smoke"}])
    );
    assert_eq!(result["structured"], json!({"echo": args}));
    // 「允许本次」不留规则：下一次调用仍要确认。
    let again = call(&s.service, request("echo-2", "echo", args, None)).await;
    assert_eq!(again["status"], "approval_required");
    s.service.stop_all().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_slow_call_cancel_reaches_server() {
    let Some(python) = smoke_python() else { return };
    let s = setup(&python).await;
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
    wait_until("slow to start on the server", || {
        logged(&s.log, "event", "slow_started")
    })
    .await;
    // 夹具每 5 个 tick（1 秒）发一条 notifications/progress：宿主按 progressToken 记到这次调用上。
    let poll: ProgressRequest = serde_json::from_value(json!({"call_id": "slow-1"})).unwrap();
    wait_until("progress recorded for the call", || {
        s.service.progress(&poll).update.is_some()
    })
    .await;
    let polled = s.service.progress(&poll);
    assert!(polled.running);
    let update = polled.update.expect("progress update");
    // 夹具第一条进度是 tick 0，所以只断言 seq。
    assert!(update.seq >= 1 && update.progress >= 0.0, "{update:?}");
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
        logged(&s.log, "method", "notifications/cancelled")
    })
    .await;
    wait_until("server-side slow cancellation", || {
        logged(&s.log, "event", "slow_cancelled")
    })
    .await;
    assert!(!logged(&s.log, "event", "slow_finished"));
    let started = log_entries(&s.log)
        .into_iter()
        .find(|e| e["event"] == "slow_started");
    let token = started.map_or(Value::Null, |e| e["progress_token"].clone());
    assert!(!token.is_null(), "host must send a progressToken");
    assert!(!s.service.progress(&poll).running);

    // 取消后连接仍可用。
    let echo = call_with_choice(
        &s.service,
        "echo-after-cancel",
        "echo",
        json!({"text": "x"}),
        CHOICE_ONCE,
    )
    .await;
    assert_eq!(echo["status"], "ok", "{echo}");
    s.service.stop_all().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_changed_definition_requires_reconfirmation() {
    let Some(python) = smoke_python() else { return };
    let s = setup(&python).await;
    let svc = &s.service;
    let first = call_with_choice(
        svc,
        "echo-always",
        "echo",
        json!({"text": "a"}),
        CHOICE_ALWAYS_TOOL,
    )
    .await;
    assert_eq!(first["status"], "ok", "{first}");
    let ruled = call(
        svc,
        request("echo-ruled", "echo", json!({"text": "b"}), None),
    )
    .await;
    assert_eq!(ruled["status"], "ok", "always-allow rule applies: {ruled}");

    // 只改工具定义（启动配置与指纹不变），重新连接后被标为「已变更」。
    std::fs::write(&s.variant, VARIANT_V2).expect("write variant");
    let summary = svc.restart(s.server_id.clone()).await.expect("restart");
    assert_eq!(summary.status, McpServerStatus::Ready);
    assert_eq!(summary.changed_tool_count, 1);
    let tools = svc
        .list_tools(s.server_id.clone(), false)
        .await
        .expect("tools");
    let echo = tools.iter().find(|t| t.name == "echo").expect("echo view");
    assert_eq!(echo.state, McpToolState::Changed);
    assert!(echo.previous.is_some());

    // 「始终允许」暂停：回到逐次确认，卡片带 diff。
    let v2_args = json!({"text": "hi", "upper": true});
    let card = call(svc, request("echo-changed", "echo", v2_args.clone(), None)).await;
    assert_eq!(card["status"], "approval_required", "{card}");
    let diff = &card["approval"]["changed_diff"];
    assert!(
        diff["previous"]["input_schema"]["properties"]
            .get("upper")
            .is_none(),
        "{diff}"
    );
    assert!(
        diff["current"]["input_schema"]["properties"]
            .get("upper")
            .is_some(),
        "{diff}"
    );

    assert_eq!(
        svc.accept_tool_changes(s.server_id.clone(), Some(vec!["echo".into()]))
            .await
            .expect("accept"),
        1
    );
    let accepted = call(svc, request("echo-accepted", "echo", v2_args, None)).await;
    assert_eq!(
        accepted["status"], "ok",
        "rule resumes after accept: {accepted}"
    );
    assert_eq!(accepted["content"][0]["text"], "HI");
    s.service.stop_all().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_disable_kills_server_and_grandchild() {
    let Some(python) = smoke_python() else { return };
    let s = setup(&python).await;
    let spawned =
        call_with_choice(&s.service, "spawn-1", "spawn_child", json!({}), CHOICE_ONCE).await;
    assert_eq!(spawned["status"], "ok", "{spawned}");
    let pid = |key: &str| {
        spawned["structured"][key]
            .as_u64()
            .and_then(|p| u32::try_from(p).ok())
            .expect("pid")
    };
    let (server_pid, child_pid) = (pid("server_pid"), pid("child_pid"));
    assert!(process_alive(server_pid) && process_alive(child_pid));

    let summary = s
        .service
        .set_enabled(s.server_id.clone(), false)
        .await
        .expect("disable");
    assert_eq!(summary.status, McpServerStatus::Disabled);
    wait_until("server process exit", || !process_alive(server_pid)).await;
    wait_until("grandchild process exit", || !process_alive(child_pid)).await;
    eprintln!(
        "fixture saw stdin close before exit: {}",
        logged(&s.log, "event", "stdin_closed")
    );

    let after = call(
        &s.service,
        request("echo-off", "echo", json!({"text": "x"}), None),
    )
    .await;
    assert_eq!(after["error_code"], LOCAL_MCP_TOOL_NOT_FOUND, "{after}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_env_allowlist_hides_unlisted_vars() {
    let Some(python) = smoke_python() else { return };
    std::env::set_var(SECRET_ENV, "smoke-secret-value");
    let s = setup(&python).await;
    let result = call_with_choice(&s.service, "env-1", "env_names", json!({}), CHOICE_ONCE).await;
    assert_eq!(result["status"], "ok", "{result}");
    let names: Vec<String> = result["structured"]["names"]
        .as_array()
        .expect("names")
        .iter()
        .filter_map(|n| n.as_str().map(str::to_ascii_uppercase))
        .collect();
    eprintln!("env names visible to the server: {names:?}");
    assert!(
        !names.iter().any(|n| n == SECRET_ENV),
        "{SECRET_ENV} leaked"
    );
    assert!(!names.iter().any(|n| n.starts_with(APP_ENV_PREFIX)));
    assert!(
        names.iter().any(|n| n == ALLOWED_ENV),
        "allow-listed PATH is passed"
    );
    s.service.stop_all().await;
}
