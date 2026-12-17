//! 停用名单构造 + 推送 HTTP 行为（经管道的假 sidecar）。
use super::*;
use crate::commands::skills::db::upsert_skill;
use crate::sidecar::pipe::fake_http::{self, FakeResponse, FakeSidecar};
use std::sync::{Arc, Mutex};
use tempfile::tempdir;

fn row(name: &str, enabled: bool) -> SkillRow {
    SkillRow {
        name: name.to_string(),
        description: format!("desc of {name}"),
        enabled,
        source: "agent".to_string(),
        ..Default::default()
    }
}

pub(crate) type Captured = Arc<Mutex<Vec<serde_json::Value>>>;

/// 假 sidecar 的代际号（同线程内唯一一个，夹具装成当前这一代）。
pub(crate) const MOCK_GENERATION: u64 = 21;
const SERVICE_UNAVAILABLE: u16 = 503;
const NOT_FOUND: u16 = 404;

/// 起一个只接 `PUT /api/v1/skills/enabled-state` 的假 sidecar；前 `failures` 次回 503。
/// 合集整组启停的测试（`security::skill_install::bundle_notify`）复用。返回的夹具要留着，丢了管道就断。
pub(crate) async fn spawn_mock(failures: usize) -> (u64, Captured, FakeSidecar) {
    let captured: Captured = Arc::new(Mutex::new(Vec::new()));
    let seen = captured.clone();
    let sidecar = fake_http::serve(MOCK_GENERATION, move |request| {
        if request.method != "PUT" || request.path != SIDECAR_SKILL_ENABLED_STATE_PATH {
            return FakeResponse::status(NOT_FOUND);
        }
        let mut seen = seen.lock().unwrap();
        seen.push(request.json());
        if seen.len() <= failures {
            return FakeResponse::ok_json(&serde_json::json!({})).with_status(SERVICE_UNAVAILABLE);
        }
        let data = serde_json::json!({ "mode": "replace", "disabled": [], "unknown": [] });
        FakeResponse::ok_json(&serde_json::json!({ "success": true, "data": data }))
    });
    (MOCK_GENERATION, captured, sidecar)
}

#[test]
fn disabled_names_are_filtered_sorted_and_deduped() {
    let rows = vec![
        row("zeta", false),
        row("alpha", true),
        row("beta", false),
        row("zeta", false),
        row("  ", false),
    ];
    assert_eq!(disabled_skill_names(&rows), vec!["beta", "zeta"]);
    assert!(disabled_skill_names(&[row("alpha", true)]).is_empty());
}

#[test]
fn payload_shape_is_stable() {
    let payload = enabled_state_payload(ENABLED_STATE_MODE_REPLACE, &["beta".to_string()], &[]);
    assert_eq!(
        payload,
        serde_json::json!({ "mode": "replace", "disabled": ["beta"], "enabled": [] })
    );
}

#[test]
fn route_and_retry_policy_lock_values() {
    assert_eq!(
        SIDECAR_SKILL_ENABLED_STATE_PATH,
        "/api/v1/skills/enabled-state"
    );
    assert_eq!(PUSH_MAX_ATTEMPTS, 3);
    assert_eq!(PUSH_RETRY_BASE_DELAY_MS, 200);
}

#[test]
fn load_disabled_reads_registry_table() {
    let dir = tempdir().unwrap();
    upsert_skill(dir.path(), row("on", true)).unwrap();
    upsert_skill(dir.path(), row("off", true)).unwrap();
    let conn = crate::commands::skills::db::open_skill_conn(dir.path()).unwrap();
    conn.execute(
        "UPDATE skill_registry SET enabled = 0 WHERE name = 'off'",
        [],
    )
    .unwrap();
    assert_eq!(load_disabled_skill_names(dir.path()).unwrap(), vec!["off"]);
}

#[tokio::test]
async fn push_from_db_sends_replace_payload_with_disabled_names() {
    let dir = tempdir().unwrap();
    upsert_skill(dir.path(), row("keep", true)).unwrap();
    upsert_skill(dir.path(), row("stop", true)).unwrap();
    let conn = crate::commands::skills::db::open_skill_conn(dir.path()).unwrap();
    conn.execute(
        "UPDATE skill_registry SET enabled = 0 WHERE name = 'stop'",
        [],
    )
    .unwrap();
    drop(conn);
    let (generation, captured, _sidecar) = spawn_mock(0).await;

    let pushed = push_disabled_from_db(generation, dir.path()).await.unwrap();

    assert_eq!(pushed, 1);
    let seen = captured.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(
        seen[0],
        serde_json::json!({ "mode": "replace", "disabled": ["stop"], "enabled": [] })
    );
}

#[tokio::test]
async fn push_retries_transient_failures() {
    let (generation, captured, _sidecar) = spawn_mock(2).await;
    let payload = enabled_state_payload(ENABLED_STATE_MODE_REPLACE, &[], &[]);
    put_enabled_state_with_retry(generation, &payload)
        .await
        .unwrap();
    assert_eq!(captured.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn push_gives_up_after_max_attempts() {
    let (generation, captured, _sidecar) = spawn_mock(usize::MAX).await;
    let payload = enabled_state_payload(ENABLED_STATE_MODE_REPLACE, &[], &[]);
    let err = put_enabled_state_with_retry(generation, &payload)
        .await
        .expect_err("all attempts fail");
    assert!(err.contains("non-2xx"), "unexpected error: {err}");
    assert_eq!(
        captured.lock().unwrap().len(),
        usize::from(PUSH_MAX_ATTEMPTS)
    );
}
