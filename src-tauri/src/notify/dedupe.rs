//! 通知去重：同一事件（多个窗口各自上报、或宿主侧多条触发）在 [`DEDUPE_TTL`] 内只弹一次。
//! 图形版命令与纯终端宿主共用一张进程级表（一个进程只有一种角色）。

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub(crate) const DEDUPE_TTL: Duration = Duration::from_secs(120);
const DEDUPE_CAPACITY: usize = 256;
static RECENT_KEYS: Mutex<VecDeque<(String, Instant)>> = Mutex::new(VecDeque::new());

/// 首次出现返回 true 并记下；TTL 内再次出现返回 false。
pub(crate) fn claim_dedupe_key(key: &str, now: Instant) -> bool {
    let mut recent = RECENT_KEYS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    while recent
        .front()
        .is_some_and(|(_, at)| now.duration_since(*at) >= DEDUPE_TTL)
    {
        recent.pop_front();
    }
    if recent.iter().any(|(seen, _)| seen == key) {
        return false;
    }
    if recent.len() >= DEDUPE_CAPACITY {
        recent.pop_front();
    }
    recent.push_back((key.to_owned(), now));
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupe_key_is_claimed_once_within_ttl() {
        let now = Instant::now();
        let key = "test-dedupe:stream-1";
        assert!(claim_dedupe_key(key, now));
        assert!(!claim_dedupe_key(key, now + Duration::from_secs(1)));
        assert!(claim_dedupe_key("test-dedupe:stream-2", now));
        assert!(claim_dedupe_key(key, now + DEDUPE_TTL));
    }

    #[test]
    fn dedupe_keeps_distinct_cards_apart() {
        let now = Instant::now();
        assert!(claim_dedupe_key("test-cards:t1:approval:a1", now));
        assert!(claim_dedupe_key("test-cards:t1:approval:a2", now));
        assert!(claim_dedupe_key("test-cards:t1:question:a1", now));
        assert!(claim_dedupe_key("test-cards:t2:approval:a1", now));
    }
}
