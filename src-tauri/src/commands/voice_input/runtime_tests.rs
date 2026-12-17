use super::contracts::{
    AUTO_STOP_SILENCE_DEFAULT_MS, AUTO_STOP_SILENCE_MAX_MS, AUTO_STOP_SILENCE_MIN_MS, IDLE_EXIT_MS,
    SEGMENT_MAX_MS, SESSION_MAX_MS,
};
use super::*;
use std::time::Duration;

const SEGMENT_MAX: Duration = Duration::from_millis(SEGMENT_MAX_MS);

#[test]
fn pause_is_clamped_and_defaults_to_three_seconds() {
    let policy = VoiceInputStartRequest::default().policy(SEGMENT_MAX);
    assert_eq!(
        policy.pause,
        Duration::from_millis(AUTO_STOP_SILENCE_DEFAULT_MS)
    );
    assert_eq!(policy.idle_exit, Duration::from_millis(IDLE_EXIT_MS));
    assert_eq!(policy.session_max, Duration::from_millis(SESSION_MAX_MS));
    assert_eq!(policy.segment_max, SEGMENT_MAX);
    let zero = VoiceInputStartRequest {
        auto_stop_silence_ms: Some(0),
    };
    assert_eq!(
        zero.policy(SEGMENT_MAX).pause,
        Duration::from_millis(AUTO_STOP_SILENCE_DEFAULT_MS)
    );
    let too_short = VoiceInputStartRequest {
        auto_stop_silence_ms: Some(1),
    };
    assert_eq!(
        too_short.policy(SEGMENT_MAX).pause,
        Duration::from_millis(AUTO_STOP_SILENCE_MIN_MS)
    );
    let too_long = VoiceInputStartRequest {
        auto_stop_silence_ms: Some(u64::MAX),
    };
    assert_eq!(
        too_long.policy(SEGMENT_MAX).pause,
        Duration::from_millis(AUTO_STOP_SILENCE_MAX_MS)
    );
}

#[test]
fn segment_limit_follows_the_stricter_model_limit() {
    assert_eq!(contracts::segment_max(None), SEGMENT_MAX);
    assert_eq!(contracts::segment_max(Some(30.0)), Duration::from_secs(30));
    assert_eq!(contracts::segment_max(Some(3600.0)), SEGMENT_MAX);
    assert_eq!(contracts::segment_max(Some(0.0)), SEGMENT_MAX);
    assert_eq!(contracts::segment_max(Some(f64::NAN)), SEGMENT_MAX);
}

#[test]
fn second_reservation_is_rejected_until_cleared() {
    let manager = VoiceInputManager::default();
    let first = manager.reserve().unwrap();
    assert!(manager.session_active());
    let error = manager.reserve().unwrap_err();
    assert_eq!(error.code, codes::VOICE_INPUT_ALREADY_ACTIVE);
    manager.clear(&first);
    assert!(!manager.session_active());
    manager.clear(&manager.reserve().unwrap());
}

#[test]
fn cancel_before_thread_ready_is_remembered() {
    let manager = VoiceInputManager::default();
    let session = manager.reserve().unwrap();
    assert!(manager
        .control(runtime::VoiceControl::Stop { emit_final: false })
        .unwrap());
    let (tx, rx) = mpsc::channel();
    manager.activate(&session, tx).unwrap();
    assert!(matches!(
        rx.try_recv(),
        Ok(runtime::VoiceControl::Stop { emit_final: false })
    ));
    manager.clear(&session);
}

#[test]
fn activity_and_stop_before_thread_ready_are_not_delivered() {
    let manager = VoiceInputManager::default();
    let session = manager.reserve().unwrap();
    assert!(!manager.control(runtime::VoiceControl::Activity).unwrap());
    assert!(!manager
        .control(runtime::VoiceControl::Stop { emit_final: true })
        .unwrap());
    let (tx, rx) = mpsc::channel();
    manager.activate(&session, tx).unwrap();
    assert!(rx.try_recv().is_err());
    assert!(manager.control(runtime::VoiceControl::Activity).unwrap());
    assert!(matches!(rx.try_recv(), Ok(runtime::VoiceControl::Activity)));
    manager.clear(&session);
}
