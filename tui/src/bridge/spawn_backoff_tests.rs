use std::time::{Duration, Instant};

use super::*;

#[test]
fn delays_grow_then_give_up_after_the_last_one() {
    let mut backoff = Backoff::default();
    for (at, delay) in LOCKED_RETRY_DELAYS.iter().enumerate() {
        assert_eq!(
            backoff.on_locked(),
            Next::RetryAfter {
                delay: *delay,
                attempt: at + 1
            }
        );
    }
    assert_eq!(backoff.on_locked(), Next::GiveUp);
    assert_eq!(backoff.on_locked(), Next::GiveUp, "放弃以后一直放弃");
    assert!(LOCKED_RETRY_DELAYS.windows(2).all(|w| w[0] < w[1]));
}

#[test]
fn delay_is_shown_in_seconds() {
    assert_eq!(delay_text(Duration::from_millis(500)), "0.5");
    assert_eq!(delay_text(Duration::from_secs(2)), "2");
}

#[test]
fn texts_carry_the_attempt_and_the_limit() {
    let text = retrying_text(Duration::from_secs(1), 2);
    assert!(text.contains("2/5"), "{text}");
    assert!(exhausted_text().contains(&LOCKED_RETRY_MAX.to_string()));
}

/// 放弃时不丢原来那句具体说明（谁拿着锁），后面接上次数和怎么处理。
#[test]
fn giving_up_keeps_the_specific_lock_holder_text() {
    let held = "LOCK-HOLDER-TEXT".to_owned();
    let text = give_up_text(Some(held.clone()));
    assert!(text.contains(&held), "{text}");
    assert!(text.contains(&LOCKED_RETRY_MAX.to_string()), "{text}");
    assert!(text.contains("--stop-host"), "{text}");
    let free = give_up_text(None);
    assert!(!free.contains(&held));
    assert!(free.contains("--stop-host"), "{free}");
}

#[test]
fn respawn_waits_for_its_time() {
    let now = Instant::now();
    assert!(!respawn_due(None, now), "没排就不拉");
    assert!(!respawn_due(Some(now + Duration::from_secs(1)), now));
    assert!(respawn_due(Some(now), now));
}
