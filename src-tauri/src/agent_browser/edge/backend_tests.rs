use super::super::tab::TAB_ENABLED_DOMAINS;
use super::*;

fn at(secs: u64) -> Instant {
    Instant::now() - Duration::from_secs(secs)
}

#[test]
fn lru_victim_is_the_oldest_evictable_session() {
    let candidates = [("old", false, at(300)), ("recent", false, at(10))];
    assert_eq!(pick_lru_victim(&candidates, "incoming"), Some("old"));
}

#[test]
fn keep_alive_sessions_are_never_evicted() {
    // 常驻会话即便是最久未用的，也要让位给更「新」的普通会话。
    let candidates = [("pinned", true, at(999)), ("plain", false, at(10))];
    assert_eq!(pick_lru_victim(&candidates, "incoming"), Some("plain"));
}

#[test]
fn the_incoming_thread_does_not_evict_itself() {
    let candidates = [("t1", false, at(999)), ("t2", false, at(10))];
    assert_eq!(pick_lru_victim(&candidates, "t1"), Some("t2"));
}

#[test]
fn tabs_enable_only_the_domains_they_consume() {
    assert!(TAB_ENABLED_DOMAINS.contains(&"Page.enable"));
    assert!(TAB_ENABLED_DOMAINS.contains(&"Runtime.enable"));
    assert!(!TAB_ENABLED_DOMAINS
        .iter()
        .any(|d| d.starts_with("Network.")));
}

#[test]
fn all_pinned_yields_no_victim_so_the_caller_exceeds_the_cap() {
    let candidates = [("a", true, at(999)), ("b", true, at(10))];
    assert_eq!(pick_lru_victim(&candidates, "incoming"), None);
}
