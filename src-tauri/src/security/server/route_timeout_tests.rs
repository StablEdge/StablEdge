use super::*;
use axum::Router;
use reqwest::StatusCode;

const SHORT_LIMIT: Duration = Duration::from_millis(50);
/// 远超 `SHORT_LIMIT`，但测试仍能很快跑完。
const SLOW_HANDLER: Duration = Duration::from_millis(300);
const TIMED_PATH: &str = "/timed";
const UNTIMED_PATH: &str = "/untimed";
const SHELL_PATH: &str = "/secure/shell/execute";

async fn slow_ok() -> &'static str {
    tokio::time::sleep(SLOW_HANDLER).await;
    "done"
}

async fn serve(app: Router) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{address}"), server)
}

#[tokio::test]
async fn timed_route_returns_504_with_unified_error_body() {
    let app = Router::new().route(TIMED_PATH, timed(post(slow_ok), SHORT_LIMIT));
    let (base, server) = serve(app).await;

    let response = reqwest::Client::new()
        .post(format!("{base}{TIMED_PATH}"))
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["success"], false);
    assert_eq!(body["error"]["type"], "SandboxTimeout");
    server.abort();
}

#[tokio::test]
async fn timed_route_passes_fast_responses_through() {
    let app = Router::new().route(TIMED_PATH, timed(post(|| async { "fast" }), SLOW_HANDLER));
    let (base, server) = serve(app).await;

    let response = reqwest::Client::new()
        .post(format!("{base}{TIMED_PATH}"))
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.text().await.unwrap(), "fast");
    server.abort();
}

/// 只包被点名的那条路由：同一 Router 里没加超时的长 handler（模拟 shell 执行）不被切断。
#[tokio::test]
async fn untimed_routes_in_same_router_are_not_cut_off() {
    let app = Router::new()
        .route(TIMED_PATH, timed(post(slow_ok), SHORT_LIMIT))
        .route(UNTIMED_PATH, post(slow_ok))
        .route(SHELL_PATH, post(slow_ok));
    let (base, server) = serve(app).await;
    let client = reqwest::Client::new();

    for path in [UNTIMED_PATH, SHELL_PATH] {
        let response = client.post(format!("{base}{path}")).send().await.unwrap();
        assert_eq!(
            response.status(),
            StatusCode::OK,
            "{path} must not time out"
        );
        assert_eq!(response.text().await.unwrap(), "done");
    }
    let timed_out = client
        .post(format!("{base}{TIMED_PATH}"))
        .send()
        .await
        .unwrap();
    assert_eq!(timed_out.status(), StatusCode::GATEWAY_TIMEOUT);
    server.abort();
}

/// 每条短读超时都要比 sidecar 侧同一调用的超时短（sidecar 值见 `python/app/security_proxy`）。
#[test]
fn every_short_read_timeout_is_shorter_than_sidecar() {
    const SIDECAR_CACHE_BOUNDARY_READ: Duration = Duration::from_secs(5);
    const SIDECAR_CONTEXT_CYCLE_READ: Duration = Duration::from_secs(15);
    const SIDECAR_PROJECT_INSTRUCTIONS_READ: Duration = Duration::from_secs(15);
    const SIDECAR_PATH_CLASSIFY: Duration = Duration::from_secs(10);
    const SIDECAR_CONFIG_SCOPE: Duration = Duration::from_secs(5);
    let pairs = [
        (CACHE_BOUNDARY_READ_TIMEOUT, SIDECAR_CACHE_BOUNDARY_READ),
        (CONTEXT_CYCLE_READ_TIMEOUT, SIDECAR_CONTEXT_CYCLE_READ),
        (
            PROJECT_INSTRUCTIONS_READ_TIMEOUT,
            SIDECAR_PROJECT_INSTRUCTIONS_READ,
        ),
        (PATH_CLASSIFY_TIMEOUT, SIDECAR_PATH_CLASSIFY),
        (CONFIG_SCOPE_TIMEOUT, SIDECAR_CONFIG_SCOPE),
    ];
    for (host, sidecar) in pairs {
        assert!(host < sidecar, "{host:?} must be shorter than {sidecar:?}");
    }
}

/// 装配点只给白名单路由套超时：写路由与长任务路由保持原样。
#[test]
fn only_whitelisted_routes_are_wrapped_in_build_router() {
    let source = include_str!("mod.rs");
    for (path, wrapper) in [
        ("/secure/config/scope", "route_timeout::config_scope()"),
        ("/secure/path/classify", "route_timeout::path_classify()"),
        (
            "/secure/cache-boundary/read",
            "route_timeout::cache_boundary_read()",
        ),
        (
            "/secure/context-cycle/read",
            "route_timeout::context_cycle_read()",
        ),
        (
            "/secure/project-instructions/read",
            "route_timeout::project_instructions_read()",
        ),
    ] {
        assert!(source.contains(path), "{path} missing");
        assert!(source.contains(wrapper), "{path} must use {wrapper}");
    }
    assert_eq!(source.matches("route_timeout::").count(), 5);
    assert!(source.contains("post(routes::cache_boundary::commit_cache_boundary)"));
    assert!(source.contains("post(routes::shell::shell_execute)"));
    assert!(source.contains("post(routes::search::search)"));
}
