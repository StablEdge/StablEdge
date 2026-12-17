//! scope 切换去重：摘要相同跳过、内容变化照推、连续切换只推最后一次、失败后不短路、
//! 无条件推送（启动 / 补推）刷新摘要。每条用例各起一个假 sidecar（代际互不相同），
//! 所以进程级缓存不会在并行用例间串扰。
use super::*;
use crate::sidecar::pipe::fake_http::{self, FakeResponse, FakeSidecar};
use crate::state::paths::DEFAULT_TENANT_ID;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use tempfile::tempdir;

/// 测试里用的去抖：足够让 `tokio::join!` 的几次调用都先登记代际再醒来。
const TEST_DEBOUNCE: Duration = Duration::from_millis(30);

/// 已推缓存是进程级、按代际记的：每条用例各拿一个独有代际，并行用例互不串扰。
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(10_000);
const OK: u16 = 200;
const SERVICE_UNAVAILABLE: u16 = 503;

struct MockSidecar {
    generation: u64,
    hits: Arc<AtomicUsize>,
    payloads: Arc<Mutex<Vec<serde_json::Value>>>,
    _sidecar: FakeSidecar,
}

fn spawn_mock(status: u16) -> MockSidecar {
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::SeqCst);
    let hits = Arc::new(AtomicUsize::new(0));
    let payloads = Arc::new(Mutex::new(Vec::new()));
    let (seen_hits, seen_payloads) = (hits.clone(), payloads.clone());
    let sidecar = fake_http::serve(generation, move |request| {
        if request.method == "POST" && request.path == SCOPE_ROUTE {
            seen_hits.fetch_add(1, Ordering::SeqCst);
            seen_payloads.lock().unwrap().push(request.json());
        }
        FakeResponse::status(status)
    });
    MockSidecar {
        generation,
        hits,
        payloads,
        _sidecar: sidecar,
    }
}

/// 只用来派生默认知识库路径；这些用例不访问该目录。
const CONFIG_USER_ROOT: &str = "test-user-root";

fn config() -> Arc<RwLock<UserConfig>> {
    Arc::new(RwLock::new(UserConfig::default_config(
        std::path::Path::new(CONFIG_USER_ROOT),
    )))
}

fn identity(user_id: &str) -> ScopeIdentity {
    ScopeIdentity {
        tenant_id: DEFAULT_TENANT_ID.to_string(),
        user_id: user_id.to_string(),
        department_id: None,
    }
}

async fn sync(
    mock: &MockSidecar,
    cfg: &Arc<RwLock<UserConfig>>,
    root: &Path,
    id: &ScopeIdentity,
) -> Result<ScopeSyncOutcome, String> {
    push_scope_if_changed_after(TEST_DEBOUNCE, mock.generation, cfg, root, id).await
}

#[tokio::test]
async fn first_switch_pushes_and_identical_switch_is_skipped() {
    let mock = spawn_mock(OK);
    let (cfg, dir, id) = (config(), tempdir().unwrap(), identity("u1"));
    assert_eq!(
        sync(&mock, &cfg, dir.path(), &id).await,
        Ok(ScopeSyncOutcome::Pushed)
    );
    assert_eq!(
        sync(&mock, &cfg, dir.path(), &id).await,
        Ok(ScopeSyncOutcome::Unchanged)
    );
    assert_eq!(mock.hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn changed_content_is_pushed_again() {
    let mock = spawn_mock(OK);
    let (cfg, dir) = (config(), tempdir().unwrap());
    sync(&mock, &cfg, dir.path(), &identity("u1"))
        .await
        .unwrap();
    let outcome = sync(&mock, &cfg, dir.path(), &identity("u2")).await;
    assert_eq!(outcome, Ok(ScopeSyncOutcome::Pushed));
    assert_eq!(mock.hits.load(Ordering::SeqCst), 2);
    let last = mock.payloads.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last["identity"]["user_id"], "u2");
}

#[tokio::test]
async fn rapid_switches_push_only_the_last_one() {
    let mock = spawn_mock(OK);
    let cfg = config();
    let (a, b, c) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let id = identity("u1");
    let (ra, rb, rc) = tokio::join!(
        sync(&mock, &cfg, a.path(), &id),
        sync(&mock, &cfg, b.path(), &id),
        sync(&mock, &cfg, c.path(), &id),
    );
    let outcomes = [ra.unwrap(), rb.unwrap(), rc.unwrap()];
    let pushed = outcomes
        .iter()
        .filter(|o| **o == ScopeSyncOutcome::Pushed)
        .count();
    let superseded = outcomes
        .iter()
        .filter(|o| **o == ScopeSyncOutcome::Superseded)
        .count();
    assert_eq!((pushed, superseded), (1, 2), "outcomes: {outcomes:?}");
    assert_eq!(mock.hits.load(Ordering::SeqCst), 1);
    let last = mock.payloads.lock().unwrap()[0].clone();
    assert_eq!(last["user_root"], c.path().to_string_lossy().to_string());
}

#[tokio::test]
async fn failed_push_does_not_short_circuit_the_next_switch() {
    let mock = spawn_mock(SERVICE_UNAVAILABLE);
    let (cfg, dir, id) = (config(), tempdir().unwrap(), identity("u1"));
    assert!(sync(&mock, &cfg, dir.path(), &id).await.is_err());
    assert!(sync(&mock, &cfg, dir.path(), &id).await.is_err());
    assert_eq!(
        mock.hits.load(Ordering::SeqCst),
        2,
        "失败不记摘要，下次照推"
    );
    assert_eq!(pushed_user_root(mock.generation), None);
}

/// 启动 / 补推走无条件推送：即使内容与已推相同也照发，并刷新摘要，
/// 之后同内容的切换才被判定为未变化。
#[tokio::test]
async fn unconditional_push_always_sends_and_refreshes_digest() {
    let mock = spawn_mock(OK);
    let (cfg, dir, id) = (config(), tempdir().unwrap(), identity("u1"));
    for _ in 0..2 {
        let payload = scope_payload(&cfg, dir.path(), &id).await;
        post_scope(mock.generation, dir.path(), payload)
            .await
            .unwrap();
    }
    assert_eq!(mock.hits.load(Ordering::SeqCst), 2);
    assert_eq!(
        pushed_user_root(mock.generation).as_deref(),
        Some(dir.path())
    );
    assert_eq!(
        sync(&mock, &cfg, dir.path(), &id).await,
        Ok(ScopeSyncOutcome::Unchanged)
    );
    assert_eq!(mock.hits.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn payload_digest_is_stable_and_content_sensitive() {
    let (cfg, dir) = (config(), tempdir().unwrap());
    let a = scope_payload(&cfg, dir.path(), &identity("u1")).await;
    let again = scope_payload(&cfg, dir.path(), &identity("u1")).await;
    let other = scope_payload(&cfg, dir.path(), &identity("u2")).await;
    assert_eq!(payload_digest(&a), payload_digest(&again));
    assert_ne!(payload_digest(&a), payload_digest(&other));
}

#[test]
fn debounce_and_timeout_lock_values() {
    assert_eq!(SCOPE_PUSH_DEBOUNCE, Duration::from_millis(120));
    assert_eq!(SCOPE_PUSH_HTTP_TIMEOUT, Duration::from_secs(5));
}
