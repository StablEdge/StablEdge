//! 用假中转连续回 401 `bad_signature`，验证经 [`super::super::push_send::send`] 的计数行为。
use super::super::fake_relay::{accept_http, bind};
use super::super::push_constants::ERROR_BAD_SIGNATURE;
use super::super::push_kind::PushKind;
use super::super::push_send::{send, SendContent};
use super::super::sign::b64u;
use super::*;

/// 计数是进程内共享的：每个测试各用自己的 push_id，并行跑也互不干扰。
const STREAK_PUSH_ID: &str = "p_streakstreakstreakstre";
const RESET_PUSH_ID: &str = "p_resetresetresetresetre";
const OTHER_PUSH_ID: &str = "p_otherotherotherotherot";
const PUSH_KEY: [u8; 32] = [3u8; 32];
const CIPHERTEXT: &str = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e";
const SENT_BODY: &str = r#"{"status":"sent","dry_run":false}"#;

async fn send_once(base: &str, push_id: &str) -> SendOutcome {
    let client = reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("client");
    send(
        &client,
        base,
        push_id,
        &b64u(&PUSH_KEY),
        SendContent {
            kind: PushKind::Done,
            ciphertext: CIPHERTEXT,
            collapse: None,
        },
    )
    .await
}

/// 假中转按顺序回一串状态：`true` = 401 bad_signature，`false` = 200。
fn script(listener: tokio::net::TcpListener, plan: Vec<bool>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let bad_body = format!(r#"{{"error":{{"code":"{ERROR_BAD_SIGNATURE}","message":"x"}}}}"#);
        for bad in plan {
            let request = accept_http(&listener).await;
            if bad {
                request.respond(401, &[], &bad_body).await;
            } else {
                request.respond(200, &[], SENT_BODY).await;
            }
        }
    })
}

fn rounds() -> usize {
    usize::try_from(PUSH_BAD_SIGNATURE_STREAK_MAX).expect("small")
}

#[tokio::test]
async fn repeated_bad_signature_marks_handle_gone() {
    let (listener, base) = bind().await;
    let relay = script(listener, vec![true; rounds()]);
    for round in 1..rounds() {
        let outcome = send_once(&base, STREAK_PUSH_ID).await;
        assert!(
            matches!(outcome, SendOutcome::Dropped(ref why) if why.starts_with("401")),
            "round {round} only drops: {outcome:?}"
        );
    }
    assert_eq!(send_once(&base, STREAK_PUSH_ID).await, SendOutcome::Gone);
    relay.await.unwrap();
    assert!(
        !streaks().contains_key(STREAK_PUSH_ID),
        "cleared once handled"
    );
}

#[tokio::test]
async fn one_success_resets_the_bad_signature_streak() {
    let (listener, base) = bind().await;
    let below = rounds() - 1;
    let mut plan = vec![true; below];
    plan.push(false);
    plan.extend(vec![true; below]);
    let relay = script(listener, plan);
    for _ in 0..below {
        let outcome = send_once(&base, RESET_PUSH_ID).await;
        assert!(matches!(outcome, SendOutcome::Dropped(_)));
    }
    assert_eq!(send_once(&base, RESET_PUSH_ID).await, SendOutcome::Sent);
    for _ in 0..below {
        let outcome = send_once(&base, RESET_PUSH_ID).await;
        assert!(
            matches!(outcome, SendOutcome::Dropped(_)),
            "streak restarted after success: {outcome:?}"
        );
    }
    relay.await.unwrap();
}

#[test]
fn other_failures_neither_count_nor_reset() {
    let dropped = || SendOutcome::Dropped("401 bad_signature".into());
    for _ in 1..rounds() {
        assert_eq!(settle(OTHER_PUSH_ID, dropped(), true), dropped());
    }
    let busy = SendOutcome::Dropped("429 rate_limited".into());
    assert_eq!(settle(OTHER_PUSH_ID, busy.clone(), false), busy);
    assert_eq!(settle(OTHER_PUSH_ID, dropped(), true), SendOutcome::Gone);
}
