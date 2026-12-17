use super::*;

const PROFILE: &str = "profile-a";
const ROOT: &str = "/srv/proj";

fn member(member_id: &str) -> ProjectMemberRoot {
    ProjectMemberRoot::Remote {
        member_id: member_id.to_string(),
        member_name: format!("{member_id}-name"),
        profile_id: PROFILE.to_string(),
        root: ROOT.to_string(),
    }
}

fn snapshot(complete: bool) -> IndexSnapshot {
    IndexSnapshot {
        complete,
        entries: vec![ProjectInstructionIndexEntry {
            member_id: "scan-member".to_string(),
            member_name: "scan-name".to_string(),
            relative_path: "AGENTS.md".to_string(),
            source_kind: "workspace_root".to_string(),
            scope_root: ".".to_string(),
            depth: 0,
            content_hash: format!("sha256:{}", "a".repeat(64)),
            byte_count: 4,
            deprecated_source: false,
        }],
    }
}

#[test]
fn hit_within_ttl_restamps_member_identity() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    let hit = cache
        .get(
            PROFILE,
            ROOT,
            &member("m1"),
            now + REMOTE_INDEX_CACHE_TTL / 2,
        )
        .expect("cache hit");
    assert!(hit.complete);
    assert_eq!(hit.entries.len(), 1);
    assert_eq!(hit.entries[0].member_id, "m1");
    assert_eq!(hit.entries[0].member_name, "m1-name");
    assert_eq!(hit.entries[0].relative_path, "AGENTS.md");
}

#[test]
fn key_requires_same_profile_and_root() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    assert!(cache.get("profile-b", ROOT, &member("m1"), now).is_none());
    assert!(cache
        .get(PROFILE, "/srv/other", &member("m1"), now)
        .is_none());
    assert!(cache.get(PROFILE, ROOT, &member("m1"), now).is_some());
}

#[test]
fn complete_index_expires_after_ttl() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    assert!(cache
        .get(PROFILE, ROOT, &member("m1"), now + REMOTE_INDEX_CACHE_TTL)
        .is_none());
    assert!(cache.slots.is_empty());
}

#[test]
fn incomplete_index_uses_shorter_ttl() {
    assert!(REMOTE_INDEX_CACHE_INCOMPLETE_TTL < REMOTE_INDEX_CACHE_TTL);
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(false), now);
    let before = now + REMOTE_INDEX_CACHE_INCOMPLETE_TTL - Duration::from_millis(1);
    assert!(
        !cache
            .get(PROFILE, ROOT, &member("m1"), before)
            .unwrap()
            .complete
    );
    assert!(cache
        .get(
            PROFILE,
            ROOT,
            &member("m1"),
            now + REMOTE_INDEX_CACHE_INCOMPLETE_TTL
        )
        .is_none());
}

#[test]
fn rule_write_invalidates_only_covering_roots_of_same_profile() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    cache.insert(PROFILE, "/srv/projects", &snapshot(true), now);
    cache.insert("profile-b", ROOT, &snapshot(true), now);
    let removed = cache.invalidate(PROFILE, "/srv/proj/services/api/AGENTS.md");
    assert_eq!(removed, 1);
    assert!(cache.get(PROFILE, ROOT, &member("m1"), now).is_none());
    assert!(cache
        .get(PROFILE, "/srv/projects", &member("m1"), now)
        .is_some());
    assert!(cache.get("profile-b", ROOT, &member("m1"), now).is_some());
}

#[test]
fn filesystem_root_is_invalidated_by_any_path() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, "/", &snapshot(true), now);
    assert_eq!(cache.invalidate(PROFILE, "/etc/AGENTS.md"), 1);
    assert!(path_within_root("/srv/a", "/srv/a"));
    assert!(!path_within_root("/srv/a", "/srv/ab/AGENTS.md"));
}

#[test]
fn capacity_evicts_earliest_expiring_entry() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, "/incomplete", &snapshot(false), now);
    for index in 1..REMOTE_INDEX_CACHE_MAX_ENTRIES {
        cache.insert(PROFILE, &format!("/r{index}"), &snapshot(true), now);
    }
    cache.insert(PROFILE, "/newest", &snapshot(true), now);
    assert_eq!(cache.slots.len(), REMOTE_INDEX_CACHE_MAX_ENTRIES);
    assert!(cache
        .get(PROFILE, "/incomplete", &member("m1"), now)
        .is_none());
    assert!(cache.get(PROFILE, "/newest", &member("m1"), now).is_some());
}

#[test]
fn fs_file_write_invalidates_only_for_rule_file_names() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    let plain =
        cache.invalidate_for_fs_change(PROFILE, "/srv/proj/a.txt", RemoteFsChange::FileWrite);
    assert_eq!(plain, 0);
    let rule = "/srv/proj/sub/agents.OVERRIDE.md";
    assert_eq!(
        cache.invalidate_for_fs_change(PROFILE, rule, RemoteFsChange::FileWrite),
        1
    );
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    let legacy = "/srv/proj/.stabledge/AGENTS.md";
    assert_eq!(
        cache.invalidate_for_fs_change(PROFILE, legacy, RemoteFsChange::FileWrite),
        1
    );
}

#[test]
fn fs_tree_change_invalidates_covering_and_nested_roots() {
    let mut cache = RemoteIndexCache::default();
    let now = Instant::now();
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    cache.insert(PROFILE, "/srv/other", &snapshot(true), now);
    cache.insert("profile-b", ROOT, &snapshot(true), now);
    // 删除 / 重命名普通目录：可能整棵含规则文件的子树进出，覆盖它的根要失效。
    let inside =
        cache.invalidate_for_fs_change(PROFILE, "/srv/proj/docs", RemoteFsChange::TreeChange);
    assert_eq!(inside, 1);
    cache.insert(PROFILE, ROOT, &snapshot(true), now);
    // 删除 / 移动根的祖先目录：位于该路径之下的根也要失效，其他 profile 不受影响。
    let ancestor = cache.invalidate_for_fs_change(PROFILE, "/srv/", RemoteFsChange::TreeChange);
    assert_eq!(ancestor, 2);
    assert!(cache.get("profile-b", ROOT, &member("m1"), now).is_some());
}

#[test]
fn fs_change_hook_clears_shared_cache() {
    let profile = "fs-hook-test-profile";
    store_remote_index(profile, ROOT, &snapshot(true));
    invalidate_remote_index_after_fs_change(profile, "/srv/proj/x.rs", RemoteFsChange::FileWrite);
    assert!(cached_remote_index(profile, ROOT, &member("m1")).is_some());
    invalidate_remote_index_after_fs_change(profile, "/srv/proj/x.rs", RemoteFsChange::TreeChange);
    assert!(cached_remote_index(profile, ROOT, &member("m1")).is_none());
}

#[tokio::test]
async fn repeated_request_hits_cache_without_rescanning_until_invalidated() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let profile = "with-cache-test-profile";
    let scans = AtomicUsize::new(0);
    let scan = || async {
        scans.fetch_add(1, Ordering::SeqCst);
        Ok(snapshot(true))
    };
    for _ in 0..3 {
        let result = index_with_cache(profile, ROOT, &member("m1"), scan)
            .await
            .unwrap();
        assert_eq!(result.entries.len(), 1);
    }
    assert_eq!(scans.load(Ordering::SeqCst), 1);
    invalidate_remote_index(profile, "/srv/proj/AGENTS.md");
    index_with_cache(profile, ROOT, &member("m1"), scan)
        .await
        .unwrap();
    assert_eq!(scans.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn failed_scan_is_not_cached() {
    let profile = "failed-scan-test-profile";
    let failed = index_with_cache(profile, ROOT, &member("m1"), || async {
        Err(SecurityError::Validation("scan failed".to_string()))
    })
    .await;
    assert!(failed.is_err());
    assert!(cached_remote_index(profile, ROOT, &member("m1")).is_none());
}

#[test]
fn shared_cache_store_hit_and_invalidate_round_trip() {
    let profile = "shared-cache-test-profile";
    store_remote_index(profile, ROOT, &snapshot(true));
    assert!(cached_remote_index(profile, ROOT, &member("m1")).is_some());
    invalidate_remote_index(profile, "/srv/proj/AGENTS.override.md");
    assert!(cached_remote_index(profile, ROOT, &member("m1")).is_none());
}
