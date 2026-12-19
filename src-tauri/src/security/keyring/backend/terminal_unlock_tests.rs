//! 终端解锁钥匙串里不碰总线的部分：启动时怎么判、调用报错和随后探测怎么算、连错冷却。

use std::time::{Duration, Instant};

use super::tries::{WrongTries, COOLDOWN, MAX_WRONG};
use super::*;

fn never_asked<T>() -> T {
    panic!("must not ask the bus for this state")
}

#[test]
fn locked_keyring_with_the_gnome_interface_can_be_unlocked_in_the_terminal() {
    let offer = startup_offer(&Availability::Locked, || Some(true), never_asked);
    assert_eq!(offer, Some(UnlockOffer::Terminal));
}

#[test]
fn locked_keyring_without_the_gnome_interface_falls_back_to_logging_in_again() {
    let offer = startup_offer(&Availability::Locked, || Some(false), never_asked);
    assert_eq!(offer, Some(UnlockOffer::Unsupported));
}

/// 内省问不到时先给机会，真解时再定。
#[test]
fn unanswered_introspection_still_offers_the_terminal_unlock() {
    let offer = startup_offer(&Availability::Locked, || None, never_asked);
    assert_eq!(offer, Some(UnlockOffer::Terminal));
}

#[test]
fn a_keyring_that_is_not_running_is_offered_only_when_the_bus_can_start_it() {
    let not_running = Availability::NoService("not running".into());
    assert_eq!(
        startup_offer(&not_running, never_asked, || true),
        Some(UnlockOffer::Terminal)
    );
    assert_eq!(startup_offer(&not_running, never_asked, || false), None);
}

#[test]
fn usable_or_missing_default_keyring_needs_no_unlock() {
    for found in [Availability::Usable, Availability::NoDefaultKeyring] {
        let offer = startup_offer(&found, never_asked, never_asked);
        assert_eq!(offer, None, "{found:?}");
    }
}

#[test]
fn offer_values_are_the_wire_contract() {
    assert_eq!(UnlockOffer::Terminal.as_str(), "terminal");
    assert_eq!(UnlockOffer::Unsupported.as_str(), "unsupported");
}

#[test]
fn a_service_that_does_not_know_the_method_is_not_supported() {
    for name in NOT_SUPPORTED_ERRORS {
        assert_eq!(
            call_error_verdict(Some(name), None),
            Err(UnlockError::Unsupported),
            "{name}"
        );
    }
}

/// GNOME 密码不对时回它自己的错名：交给随后的探测定。
#[test]
fn other_errors_from_the_service_are_settled_by_the_probe() {
    let verdict = call_error_verdict(Some("org.gnome.keyring.Error.Denied"), Some("denied"));
    assert_eq!(verdict, Ok(()));
}

#[test]
fn silence_from_the_bus_is_a_failure() {
    for name in [Some("org.freedesktop.DBus.Error.NoReply"), None] {
        let verdict = call_error_verdict(name, Some("timeout"));
        assert!(matches!(verdict, Err(UnlockError::Failed(_))), "{name:?}");
    }
}

#[test]
fn the_probe_after_sending_decides_between_unlocked_and_wrong_password() {
    assert_eq!(verdict(Availability::Usable), Ok(()));
    let still_locked = verdict(Availability::Locked);
    assert_eq!(still_locked, Err(UnlockError::WrongPassword));
    assert!(matches!(
        verdict(Availability::NoDefaultKeyring),
        Err(UnlockError::Failed(_))
    ));
    assert!(matches!(
        verdict(Availability::NoService("gone".into())),
        Err(UnlockError::Failed(_))
    ));
}

#[test]
fn repeated_wrong_passwords_start_a_cooldown_that_runs_out() {
    let start = Instant::now();
    let mut tries = WrongTries::new();
    for _ in 1..MAX_WRONG {
        tries.fail(start);
        assert_eq!(tries.wait_left(start), None);
    }
    tries.fail(start);
    assert_eq!(tries.wait_left(start), Some(COOLDOWN));
    assert_eq!(tries.wait_left(start + COOLDOWN), None);
    // 冷却开始时计数归零：冷却过后又有完整的几次机会。
    let later = start + COOLDOWN + Duration::from_secs(1);
    tries.fail(later);
    assert_eq!(tries.wait_left(later), None);
}

#[test]
fn unlocking_clears_the_wrong_count() {
    let now = Instant::now();
    let mut tries = WrongTries::new();
    for _ in 1..MAX_WRONG {
        tries.fail(now);
    }
    tries.reset();
    tries.fail(now);
    assert_eq!(tries.wait_left(now), None);
    assert_eq!(tries, {
        let mut one = WrongTries::new();
        one.fail(now);
        one
    });
}

#[test]
fn only_one_unlock_runs_at_a_time() {
    let held = InFlight::acquire().expect("first");
    assert!(InFlight::acquire().is_none());
    drop(held);
    assert!(InFlight::acquire().is_some());
}
