//! `push_scope_to_sidecar` 的回归测试。
//!
//! 评审 v2 把"非 2xx 也必须走 Err"作为 `Ready` 契约的一部分：发送本身
//! 不把 4xx/5xx 当成错误，漏掉 `.error_for_status()` 就会让 500 被
//! 当成推送成功，再次触发假 ready。本模块用管道夹具在本线程起一个最小
//! 假 sidecar，直接覆盖两类真实风险：
//! 1. HTTP 分支：2xx → Ok、4xx/5xx → Err；
//! 2. scope payload：`conversations_dir` / `skills_dir` / `cache_dir`
//!    必须继续由 `state::paths` 常量推导，而不是回退成散落字面量。

use super::scope_push::{
    push_scope_to_sidecar, push_scope_to_sidecar_with_retry, resync_sidecar_scope,
    SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS, SIDECAR_SCOPE_PUSH_RETRY_BASE_DELAY_MS,
};
use super::startup::{post_sidecar_init, SIDECAR_START_MAX_ATTEMPTS};
use crate::security::UserConfig;
use crate::sidecar::pipe::fake_http::{self, FakeResponse, FakeSidecar};
use crate::state::paths::{self, DEFAULT_TENANT_ID};
use crate::state::types::ScopeIdentity;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use tempfile::tempdir;
use tokio::sync::RwLock;

const OK: u16 = 200;
const NOT_FOUND: u16 = 404;
const INTERNAL_SERVER_ERROR: u16 = 500;
const SERVICE_UNAVAILABLE: u16 = 503;
const SCOPE_ROUTE: &str = "/api/v1/settings/scope";

/// scope 已推缓存和补推冷却都是进程级、按代际记的：每个假 sidecar 拿一个独有代际。
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(20_000);

fn next_generation() -> u64 {
    NEXT_GENERATION.fetch_add(1, Ordering::SeqCst)
}

/// 起一个对任何请求都回指定状态码的假 sidecar。返回代际 + 夹具；夹具丢了管道就断。
async fn spawn_mock_sidecar(status: u16) -> (u64, FakeSidecar) {
    let generation = next_generation();
    let sidecar = fake_http::serve(generation, move |_| FakeResponse::status(status));
    (generation, sidecar)
}

/// 前 `failures` 次返回 503，之后返回 200，并暴露请求计数。
async fn spawn_recovering_mock_sidecar(failures: usize) -> (u64, FakeSidecar, Arc<AtomicUsize>) {
    let generation = next_generation();
    let requests = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    let sidecar = fake_http::serve(generation, move |_| {
        if seen.fetch_add(1, Ordering::SeqCst) < failures {
            FakeResponse::status(SERVICE_UNAVAILABLE)
        } else {
            FakeResponse::status(OK)
        }
    });
    (generation, sidecar, requests)
}

/// 起一个可抓取 `POST /api/v1/settings/scope` JSON payload 的假 sidecar。
/// 适用于"路径字段是否仍由 `state::paths` 常量生成"这类行为级回归测试。
async fn spawn_mock_sidecar_with_payload(
    status: u16,
) -> (
    u64,
    FakeSidecar,
    tokio::sync::oneshot::Receiver<serde_json::Value>,
) {
    let generation = next_generation();
    let (payload_tx, payload_rx) = tokio::sync::oneshot::channel::<serde_json::Value>();
    let payload_tx = std::sync::Mutex::new(Some(payload_tx));
    let sidecar = fake_http::serve(generation, move |request| {
        if request.path == SCOPE_ROUTE {
            if let Some(tx) = payload_tx.lock().unwrap().take() {
                let _ = tx.send(request.json());
            }
        }
        FakeResponse::status(status)
    });
    (generation, sidecar, payload_rx)
}

/// 只用来派生默认知识库路径；这些用例不访问该目录。
const CONFIG_USER_ROOT: &str = "test-user-root";

fn default_user_config() -> Arc<RwLock<UserConfig>> {
    Arc::new(RwLock::new(UserConfig::default_config(
        std::path::Path::new(CONFIG_USER_ROOT),
    )))
}

fn test_identity() -> ScopeIdentity {
    ScopeIdentity {
        tenant_id: DEFAULT_TENANT_ID.to_string(),
        user_id: "test-user".to_string(),
        department_id: None,
    }
}

#[tokio::test]
async fn push_scope_returns_ok_on_2xx() {
    let (generation, _sidecar) = spawn_mock_sidecar(OK).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let result = push_scope_to_sidecar(generation, &cfg, &user_root, &test_identity()).await;
    assert!(result.is_ok(), "expected Ok on 200, got {:?}", result);
}

#[tokio::test]
async fn push_scope_returns_err_on_500() {
    let (generation, _sidecar) = spawn_mock_sidecar(INTERNAL_SERVER_ERROR).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let result = push_scope_to_sidecar(generation, &cfg, &user_root, &test_identity()).await;
    let err = result.expect_err("expected Err on 500");
    assert!(
        err.contains("non-2xx"),
        "error message should route through error_for_status branch, got: {}",
        err
    );
}

#[tokio::test]
async fn push_scope_returns_err_on_404() {
    // 4xx 同样必须被视为失败——sidecar 版本不匹配 / scope 路由未注册时的常见表现。
    let (generation, _sidecar) = spawn_mock_sidecar(NOT_FOUND).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let result = push_scope_to_sidecar(generation, &cfg, &user_root, &test_identity()).await;
    let err = result.expect_err("expected Err on 404");
    assert!(
        err.contains("non-2xx"),
        "error message should route through error_for_status branch, got: {}",
        err
    );
}

#[tokio::test]
async fn push_scope_returns_err_on_transport_failure() {
    // 本线程没有在跑的 sidecar → 管道发不出去，走 `(transport)` 分支。
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let result = push_scope_to_sidecar(next_generation(), &cfg, &user_root, &test_identity()).await;
    let err = result.expect_err("expected Err on refused connect");
    assert!(
        err.contains("transport"),
        "error message should route through transport branch, got: {}",
        err
    );
}

#[tokio::test]
async fn push_scope_retry_recovers_from_transient_failures() {
    let (generation, _sidecar, requests) = spawn_recovering_mock_sidecar(2).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");

    let result =
        push_scope_to_sidecar_with_retry(generation, &cfg, dir.path(), &test_identity()).await;

    assert!(
        result.is_ok(),
        "expected third scope attempt to recover, got {:?}",
        result
    );
    assert_eq!(requests.load(Ordering::SeqCst), 3);
}

/// `resync_sidecar_scope` 的三段行为一次测完。
///
/// 刻意合在一条用例里：冷却状态是进程级 static，拆成多条会在同一测试二进制
/// 里并行互相污染（先跑成功的那条会让失败那条命中冷却而返回 true）。
#[tokio::test]
async fn scope_resync_gates_by_single_flight_and_cooldown() {
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");

    // 1) 推不动就不该让调用方重放请求，也不该占用冷却窗口。
    let (bad_generation, _bad_sidecar) = spawn_mock_sidecar(SERVICE_UNAVAILABLE).await;
    assert!(!resync_sidecar_scope(bad_generation, &cfg, dir.path(), &test_identity()).await);

    // 2) 一次页面打开会并发打多个请求，全都带回 SCOPE_NOT_PUSHED；它们必须
    //    共享同一次补推，而不是各推一次（sidecar 每收一次 scope 都重挂 watcher）。
    let (generation, _sidecar, requests) = spawn_recovering_mock_sidecar(0).await;
    let identity = test_identity();
    let (a, b, c) = tokio::join!(
        resync_sidecar_scope(generation, &cfg, dir.path(), &identity),
        resync_sidecar_scope(generation, &cfg, dir.path(), &identity),
        resync_sidecar_scope(generation, &cfg, dir.path(), &identity),
    );
    assert!(a && b && c, "all siblings should be cleared to replay");
    assert_eq!(requests.load(Ordering::SeqCst), 1);

    // 3) 窗口内的后续失败（例如用户根本没配知识库目录，补推治不好）不叠推。
    assert!(resync_sidecar_scope(generation, &cfg, dir.path(), &test_identity()).await);
    assert_eq!(requests.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn push_scope_payload_uses_paths_constants() {
    let (generation, _sidecar, payload_rx) = spawn_mock_sidecar_with_payload(OK).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let result = push_scope_to_sidecar(generation, &cfg, &user_root, &test_identity()).await;
    assert!(result.is_ok(), "expected Ok on 200, got {:?}", result);

    let payload = payload_rx
        .await
        .expect("mock sidecar should capture one scope payload");

    let read_path = |key: &str| {
        payload
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or_else(|| panic!("missing string field in scope payload: {}", key))
    };

    let expect_conversations = user_root.join(paths::CONVERSATIONS);
    let expect_skills = user_root.join(paths::SKILLS);
    let expect_cache = user_root.join(paths::CACHE);

    assert_eq!(
        read_path("user_root"),
        user_root.to_string_lossy(),
        "`user_root` should stay aligned with caller input"
    );
    assert_eq!(
        read_path("conversations_dir"),
        expect_conversations.to_string_lossy(),
        "`conversations_dir` should be derived from paths::CONVERSATIONS"
    );
    assert_eq!(
        read_path("skills_dir"),
        expect_skills.to_string_lossy(),
        "`skills_dir` should be derived from paths::SKILLS"
    );
    assert_eq!(
        read_path("cache_dir"),
        expect_cache.to_string_lossy(),
        "`cache_dir` should be derived from paths::CACHE"
    );
}

/// **P4-1 行为级门禁**：scope payload 顶层 `identity` 三段必须按调用方
/// 提供的值原样下发，且字段顺序与拼写不能漂移。
#[tokio::test]
async fn push_scope_payload_includes_identity() {
    let (generation, _sidecar, payload_rx) = spawn_mock_sidecar_with_payload(OK).await;
    let cfg = default_user_config();
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().to_path_buf();

    let identity = ScopeIdentity {
        tenant_id: "default".to_string(),
        user_id: "uid-abc".to_string(),
        department_id: None,
    };

    let result = push_scope_to_sidecar(generation, &cfg, &user_root, &identity).await;
    assert!(result.is_ok(), "expected Ok on 200, got {:?}", result);

    let payload = payload_rx
        .await
        .expect("mock sidecar should capture one scope payload");

    let id = payload
        .get("identity")
        .expect("scope payload must include identity object");

    assert_eq!(
        id.get("tenant_id").and_then(|v| v.as_str()),
        Some("default")
    );
    assert_eq!(id.get("user_id").and_then(|v| v.as_str()), Some("uid-abc"));
    assert!(
        id.get("department_id")
            .map(|v| v.is_null())
            .unwrap_or(false),
        "department_id must be present and null in P4-1 shape, got {:?}",
        id.get("department_id")
    );
}

/// 就绪后置初始化：scope 之后、首轮 reload 之前，把 DB 里的停用名单整批推给 sidecar。
#[tokio::test]
async fn post_init_pushes_disabled_names_before_reload() {
    use crate::commands::skills::db::{open_skill_conn, upsert_skill, SkillRow};
    use crate::commands::skills::enabled_state::SIDECAR_SKILL_ENABLED_STATE_PATH;

    let dir = tempdir().expect("tempdir");
    for name in ["kept", "stopped"] {
        let row = SkillRow {
            name: name.to_string(),
            enabled: true,
            source: "agent".to_string(),
            ..Default::default()
        };
        upsert_skill(dir.path(), row).unwrap();
    }
    open_skill_conn(dir.path())
        .unwrap()
        .execute(
            "UPDATE skill_registry SET enabled = 0 WHERE name = 'stopped'",
            [],
        )
        .unwrap();

    let calls: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let seen = calls.clone();
    let generation = next_generation();
    let _sidecar = fake_http::serve(generation, move |request| {
        let ok = serde_json::json!({ "success": true, "data": null });
        match (request.method.as_str(), request.path.as_str()) {
            ("POST", SCOPE_ROUTE) => FakeResponse::status(OK),
            ("PUT", SIDECAR_SKILL_ENABLED_STATE_PATH) => {
                seen.lock()
                    .unwrap()
                    .push(format!("enabled-state{}", request.json()));
                FakeResponse::ok_json(&ok)
            }
            ("POST", "/api/v1/skills/reload") => {
                seen.lock().unwrap().push("reload".to_string());
                FakeResponse::ok_json(&ok)
            }
            _ => FakeResponse::status(NOT_FOUND),
        }
    });

    let result = post_sidecar_init(
        generation,
        &default_user_config(),
        dir.path(),
        &test_identity(),
    )
    .await;
    assert!(result.is_ok());

    let calls = calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 2, "unexpected calls: {calls:?}");
    let pushed: serde_json::Value =
        serde_json::from_str(calls[0].trim_start_matches("enabled-state")).unwrap();
    assert_eq!(
        pushed,
        serde_json::json!({ "mode": "replace", "disabled": ["stopped"], "enabled": [] })
    );
    assert!(calls[1].starts_with("reload"));
}

#[test]
fn sidecar_start_max_attempts_lock_value() {
    assert_eq!(SIDECAR_START_MAX_ATTEMPTS, 2);
}

#[test]
fn sidecar_scope_retry_policy_lock_values() {
    assert_eq!(SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS, 3);
    assert_eq!(SIDECAR_SCOPE_PUSH_RETRY_BASE_DELAY_MS, 200);
}
