use super::*;
use crate::mobile::relay::fake_relay::{accept_http, bind, HttpRequest};
use crate::mobile::relay::push_constants::{ERROR_MAINTENANCE, REVOKE_REASON_UNPAIR};
use crate::mobile::relay::push_kind::PushKind;
use crate::mobile::relay::sign::b64u;
use crate::mobile::relay::test_vectors::{section, text};

const TEST_PUSH_ID: &str = "p_testtesttesttesttestte";
const TEST_PUSH_KEY: Key32 = [3u8; 32];
const CIPHERTEXT: &str = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e";
const SENT_BODY: &str = r#"{"status":"sent","dry_run":false}"#;

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("client")
}

fn secret() -> String {
    b64u(&TEST_PUSH_KEY)
}

fn content(kind: PushKind) -> SendContent<'static> {
    SendContent {
        kind,
        ciphertext: CIPHERTEXT,
        collapse: None,
    }
}

/// 假中转按 §1.2 验签：签的是收到的原始体字节。
fn assert_signed(request: &HttpRequest, path: &str) -> serde_json::Value {
    assert_eq!(request.line, format!("POST {path} HTTP/1.1"));
    assert_eq!(request.header("content-type"), Some(CONTENT_TYPE_JSON));
    assert_eq!(
        request.header(HEADER_SIGNATURE),
        Some(http_signature(&TEST_PUSH_KEY, path, &request.body).as_str()),
        "signature over raw body bytes"
    );
    serde_json::from_slice(&request.body).expect("json body")
}

fn error_body(code: &str) -> String {
    format!(r#"{{"error":{{"code":"{code}","message":"x"}}}}"#)
}

#[test]
fn send_body_and_signature_match_vector() {
    let a = section("a_push_send_signature");
    let expected = text(&a, "request_body_utf8");
    let parsed: serde_json::Value = serde_json::from_str(&expected).unwrap();
    let fields = SendContent {
        kind: serde_json::from_value(parsed["kind"].clone()).unwrap(),
        ciphertext: parsed["ciphertext"].as_str().unwrap(),
        collapse: None,
    };
    let ts = parsed["ts"].as_i64().unwrap();
    let nonce = parsed["nonce"].as_str().unwrap();
    let body = send_body(&text(&a, "push_id"), fields, ts, nonce);
    assert_eq!(String::from_utf8(body.clone()).unwrap(), expected);
    // 带合并标识时只在末尾多一个字段（D9）。
    let collapsed = SendContent {
        collapse: Some("c"),
        ..fields
    };
    let with = String::from_utf8(send_body(&text(&a, "push_id"), collapsed, ts, nonce)).unwrap();
    assert_eq!(
        with,
        format!("{},\"collapse\":\"c\"}}", expected.trim_end_matches('}'))
    );
    let key = decode_key(&text(&a, "push_secret_b64u")).unwrap();
    assert_eq!(
        http_signature(&key, PATH_PUSH_SEND, &body),
        text(&a, "x_relay_signature")
    );
    assert_eq!(
        parsed["ciphertext"].as_str().unwrap(),
        text(&section("b_notify"), "envelope_b64u")
    );
}

#[test]
fn revoke_body_field_order_is_fixed() {
    let body = revoke_body(TEST_PUSH_ID, 1_793_404_800_000, "n", REVOKE_REASON_UNPAIR);
    assert_eq!(
        String::from_utf8(body).unwrap(),
        format!(
            r#"{{"push_id":"{TEST_PUSH_ID}","ts":1793404800000,"nonce":"n","reason":"unpair"}}"#
        )
    );
}

#[tokio::test]
async fn send_succeeds_with_signed_millisecond_body() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        let body = assert_signed(&request, PATH_PUSH_SEND);
        request.respond(200, &[], SENT_BODY).await;
        body
    });
    let outcome = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Approval),
    )
    .await;
    assert_eq!(outcome, SendOutcome::Sent);
    let body = relay.await.unwrap();
    assert_eq!(body["push_id"], TEST_PUSH_ID);
    assert_eq!(body["kind"], "approval");
    assert_eq!(body["ciphertext"], CIPHERTEXT);
    assert!(body.get("collapse").is_none(), "no collapse unless grouped");
    assert!(
        (body["ts"].as_i64().unwrap() - now_ms()).abs() < 60_000,
        "ms ts"
    );
    assert_eq!(body["nonce"].as_str().unwrap().len(), 22);
}

#[tokio::test]
async fn handle_gone_is_final_and_not_retried() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        assert_signed(&request, PATH_PUSH_SEND);
        request.respond(410, &[], &error_body("handle_gone")).await;
        // 300 ms 内再来一条请求就说明客户端重试了。
        tokio::time::timeout(Duration::from_millis(300), accept_http(&listener))
            .await
            .is_err()
    });
    let outcome = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Done),
    )
    .await;
    assert_eq!(outcome, SendOutcome::Gone);
    assert!(relay.await.unwrap(), "no second request after 410");
}

#[tokio::test]
async fn rate_limited_send_is_dropped_without_retry() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        request
            .respond(
                429,
                &[(HEADER_RETRY_AFTER, "60".into())],
                &error_body("rate_limited"),
            )
            .await;
        tokio::time::timeout(Duration::from_millis(300), accept_http(&listener))
            .await
            .is_err()
    });
    let outcome = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Done),
    )
    .await;
    assert!(matches!(outcome, SendOutcome::Dropped(ref why) if why.starts_with("429")));
    assert!(relay.await.unwrap(), "429 on send is not retried");
}

#[tokio::test]
async fn apns_throttled_retries_once_after_retry_after() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let first = accept_http(&listener).await;
        let first_nonce = assert_signed(&first, PATH_PUSH_SEND)["nonce"].clone();
        first
            .respond(
                503,
                &[(HEADER_RETRY_AFTER, "0".into())],
                &error_body(ERROR_APNS_THROTTLED),
            )
            .await;
        let second = accept_http(&listener).await;
        let second_nonce = assert_signed(&second, PATH_PUSH_SEND)["nonce"].clone();
        second
            .respond(
                503,
                &[(HEADER_RETRY_AFTER, "0".into())],
                &error_body(ERROR_APNS_THROTTLED),
            )
            .await;
        first_nonce != second_nonce
    });
    let outcome = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Question),
    )
    .await;
    assert!(matches!(outcome, SendOutcome::Dropped(_)), "only one retry");
    assert!(relay.await.unwrap(), "retry re-signs with a fresh nonce");
}

#[tokio::test]
async fn maintenance_is_dropped_and_stale_timestamp_resyncs() {
    let (listener, base) = bind().await;
    let skew_ms: i64 = 3_600_000;
    let relay = tokio::spawn(async move {
        accept_http(&listener)
            .await
            .respond(
                503,
                &[(HEADER_RETRY_AFTER, "30".into())],
                &error_body(ERROR_MAINTENANCE),
            )
            .await;
        let server_time = now_ms() + skew_ms;
        let stale = format!(
            r#"{{"error":{{"code":"stale_timestamp","message":"x"}},"server_time":{server_time}}}"#
        );
        accept_http(&listener).await.respond(401, &[], &stale).await;
        let resigned = accept_http(&listener).await;
        let body = assert_signed(&resigned, PATH_PUSH_SEND);
        resigned.respond(200, &[], SENT_BODY).await;
        body["ts"].as_i64().unwrap() - now_ms()
    });
    let first = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Done),
    )
    .await;
    assert!(matches!(first, SendOutcome::Dropped(_)));
    let second = send(
        &client(),
        &base,
        TEST_PUSH_ID,
        &secret(),
        content(PushKind::Done),
    )
    .await;
    assert_eq!(second, SendOutcome::Sent);
    assert!(
        relay.await.unwrap() > skew_ms / 2,
        "ts corrected by server time"
    );
}

#[tokio::test]
async fn revoke_handle_posts_signed_body_and_rejects_bad_secret() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        let body = assert_signed(&request, PATH_PUSH_REVOKE);
        request.respond(200, &[], r#"{"status":"revoked"}"#).await;
        body
    });
    assert!(
        revoke_handle(
            &client(),
            &base,
            TEST_PUSH_ID,
            &secret(),
            REVOKE_REASON_UNPAIR
        )
        .await
    );
    let body = relay.await.unwrap();
    assert_eq!(body["reason"], REVOKE_REASON_UNPAIR);
    assert!(!revoke_handle(&client(), &base, TEST_PUSH_ID, "bad", REVOKE_REASON_UNPAIR).await);
    assert_eq!(
        send(
            &client(),
            "ftp://x",
            TEST_PUSH_ID,
            &secret(),
            content(PushKind::Test),
        )
        .await,
        SendOutcome::Dropped("bad_handle".into())
    );
}
