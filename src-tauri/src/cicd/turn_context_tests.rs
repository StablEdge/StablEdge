use super::*;
use crate::cicd::store::CicdStore;
use crate::forge::store::{AccountStore, MemorySecretStore};
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;

fn run(id: &str, state: CicdRunState) -> CicdRun {
    CicdRun {
        id: id.into(),
        number: None,
        name: "ci".into(),
        config_path: None,
        branch: None,
        commit: "abc1234".into(),
        event: None,
        state,
        web_url: None,
        created_at: None,
        updated_at: None,
        attempt: None,
    }
}

#[test]
fn latest_failed_picks_newest_failure_within_window() {
    let runs = vec![
        run("1", CicdRunState::Success),
        run("2", CicdRunState::Failed),
        run("3", CicdRunState::Failed),
    ];
    assert_eq!(latest_failed(&runs).map(|r| r.id.as_str()), Some("2"));
    assert!(latest_failed(&[run("1", CicdRunState::Running)]).is_none());

    let mut old = vec![run("ok", CicdRunState::Success); c::CONTEXT_RECENT_RUNS];
    old.push(run("old", CicdRunState::Failed));
    assert!(
        latest_failed(&old).is_none(),
        "超出最近窗口的失败不再带进上下文"
    );
}

#[test]
fn cache_hits_within_ttl_and_expires_after() {
    let mut cache = BTreeMap::new();
    let start = Instant::now();
    let value = json!({ "repoRoot": "D:/repo" });
    remember_in(&mut cache, "D:/repo", start, &value);

    assert_eq!(cached_in(&cache, "D:/repo", start), Some(value));
    assert_eq!(cached_in(&cache, "D:/other", start), None);
    let later = start + c::CONTEXT_TTL + Duration::from_secs(1);
    assert_eq!(cached_in(&cache, "D:/repo", later), None);

    remember_in(&mut cache, "D:/next", later, &json!({}));
    assert!(!cache.contains_key("D:/repo"), "写入时清掉过期条目");
}

#[tokio::test]
async fn non_cicd_thread_has_no_context() {
    let dir = tempdir().expect("tempdir");
    let ctx = Ctx {
        accounts: AccountStore::new(
            dir.path(),
            "user-hash".into(),
            Arc::new(MemorySecretStore::default()),
        ),
        store: CicdStore::new(dir.path()),
    };
    assert!(for_thread(&ctx, "thread-plain").await.is_none());
}
