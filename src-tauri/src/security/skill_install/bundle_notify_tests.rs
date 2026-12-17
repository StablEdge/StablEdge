use super::*;
use crate::commands::skills::db::{open_skill_conn, upsert_skill, SkillRow};
use crate::commands::skills::enabled_state::tests::spawn_mock;
use serde_json::json;

fn seed(root: &Path, name: &str, enabled: bool) {
    upsert_skill(
        root,
        SkillRow {
            name: name.to_string(),
            source: "upload".to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    open_skill_conn(root)
        .unwrap()
        .execute(
            "UPDATE skill_registry SET enabled = ?2 WHERE name = ?1",
            rusqlite::params![name, enabled as i64],
        )
        .unwrap();
}

#[test]
fn patch_payload_puts_members_on_the_right_side() {
    let names = vec![
        "b".to_string(),
        "a".to_string(),
        " ".to_string(),
        "a".to_string(),
    ];
    assert_eq!(
        bundle_patch_payload(&names, false),
        json!({ "mode": "patch", "disabled": ["a", "b"], "enabled": [] })
    );
    assert_eq!(
        bundle_patch_payload(&names, true),
        json!({ "mode": "patch", "disabled": [], "enabled": ["a", "b"] })
    );
    assert_eq!(ENABLED_STATE_MODE_PATCH, "patch");
}

#[tokio::test]
async fn disable_group_sends_patch_then_db_resync() {
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path(), "m1", false);
    seed(dir.path(), "m2", false);
    seed(dir.path(), "other", true);
    let (generation, captured, _sidecar) = spawn_mock(0).await;

    let members = vec!["m2".to_string(), "m1".to_string()];
    notify_sidecar_enabled(generation, dir.path(), &members, false)
        .await
        .unwrap();

    let seen = captured.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        seen[0],
        json!({ "mode": "patch", "disabled": ["m1", "m2"], "enabled": [] })
    );
    assert_eq!(
        seen[1],
        json!({ "mode": "replace", "disabled": ["m1", "m2"], "enabled": [] })
    );
}

#[tokio::test]
async fn enable_group_sends_patch_with_enabled_names() {
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path(), "m1", true);
    // 整组启用期间用户单独停用了别的 Skill：补推以库为准带上它。
    seed(dir.path(), "solo-off", false);
    let (generation, captured, _sidecar) = spawn_mock(0).await;

    notify_sidecar_enabled(generation, dir.path(), &["m1".to_string()], true)
        .await
        .unwrap();

    let seen = captured.lock().unwrap();
    assert_eq!(
        seen[0],
        json!({ "mode": "patch", "disabled": [], "enabled": ["m1"] })
    );
    assert_eq!(
        seen[1],
        json!({ "mode": "replace", "disabled": ["solo-off"], "enabled": [] })
    );
}

#[tokio::test]
async fn failure_is_reported_after_both_attempts() {
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path(), "m1", false);
    let (generation, captured, _sidecar) = spawn_mock(usize::MAX).await;
    let err = notify_sidecar_enabled(generation, dir.path(), &["m1".to_string()], false)
        .await
        .expect_err("sidecar keeps failing");
    assert!(err.contains("non-2xx"), "{err}");
    let attempts = usize::from(crate::commands::skills::enabled_state::PUSH_MAX_ATTEMPTS);
    assert_eq!(captured.lock().unwrap().len(), attempts * 2);
}
