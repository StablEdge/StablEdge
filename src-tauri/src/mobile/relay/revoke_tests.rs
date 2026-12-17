use std::sync::{Arc, Mutex};

use futures_util::SinkExt;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use super::*;
use crate::mobile::relay::codes::{MOBILE_RELAY_REVOKED, MOBILE_RELAY_REVOKE_FAILED};
use crate::mobile::relay::constants::{
    CLOSE_REVOKED, HEADER_NONCE, HEADER_TS, PATH_RV_HOST, PATH_RV_REGISTER,
};
use crate::mobile::relay::control::{run, Incoming};
use crate::mobile::relay::dial::Signer;
use crate::mobile::relay::fake_relay::{
    accept_http, accept_signed, bind, reject_upgrade, HttpRequest, TEST_RV_ID, TEST_RV_KEY,
};
use crate::mobile::relay::sign::b64u;

/// 中转放宽后的作废时间窗（§1.2）：`[now − 30 天, now + 120 s]`。
const WINDOW_PAST_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const WINDOW_FUTURE_MS: i64 = 120_000;
const FIXED_TS_MS: i64 = 1_793_404_800_000;
/// 用 Python `hmac` 对同一 key / body 独立算出的签名（与中转 sig.rs 同一规范串）。
const FIXED_SIGNATURE: &str = "v1=G9V3CBkD1lHMYy06uTKT9pPrSjRL2y7r19WXkGD9Uko";

pub(super) fn registration() -> Registration {
    Registration {
        rv_id: TEST_RV_ID.into(),
        rv_secret: b64u(&TEST_RV_KEY),
        kv: 1,
    }
}

/// 不走系统代理：回环上的假中转必须直连。
pub(super) fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("client")
}

/// 假中转的验签与时间窗判定（照 relay/src/rv/revoke.rs 的顺序：先验签，再查窗）。
fn verdict(body: &[u8], signature: &str, now: i64) -> &'static str {
    if signature != revoke_signature(&TEST_RV_KEY, body) {
        return "bad_signature";
    }
    let parsed: serde_json::Value = serde_json::from_slice(body).expect("json");
    let ts = parsed["ts"].as_i64().expect("ts");
    if ts < now - WINDOW_PAST_MS || ts > now + WINDOW_FUTURE_MS {
        return ERROR_STALE_TIMESTAMP;
    }
    "ok"
}

pub(super) fn assert_revoke_request(request: &HttpRequest) {
    assert_eq!(request.line, format!("POST {PATH_RV_REVOKE} HTTP/1.1"));
    assert_eq!(request.header("content-type"), Some(REVOKE_CONTENT_TYPE));
    assert!(request.header(HEADER_TS).is_none());
    assert!(request.header(HEADER_NONCE).is_none());
}

fn signature_of(request: &HttpRequest) -> String {
    request
        .header(HEADER_SIGNATURE)
        .unwrap_or_default()
        .to_owned()
}

pub(super) const REVOKED_BODY: &str = r#"{"status":"revoked","push":[]}"#;

#[test]
fn signature_matches_fixed_vector_and_body_shape() {
    let body = revoke_body(TEST_RV_ID, FIXED_TS_MS);
    assert_eq!(
        String::from_utf8(body.clone()).unwrap(),
        r#"{"rv_id":"r_testrv","ts":1793404800000}"#
    );
    assert_eq!(revoke_signature(&TEST_RV_KEY, &body), FIXED_SIGNATURE);
}

#[test]
fn reordered_json_fails_verification() {
    let body = revoke_body(TEST_RV_ID, FIXED_TS_MS);
    let signature = revoke_signature(&TEST_RV_KEY, &body);
    // 语义相同、字节不同：中转按原始字节验签，必须失败。
    let reordered = br#"{"ts":1793404800000,"rv_id":"r_testrv"}"#;
    assert_eq!(verdict(reordered, &signature, FIXED_TS_MS), "bad_signature");
    assert_eq!(verdict(&body, &signature, FIXED_TS_MS), "ok");
}

#[test]
fn seconds_timestamp_is_stale() {
    let now = now_ms();
    let body = revoke_body(TEST_RV_ID, now / 1000);
    let signature = revoke_signature(&TEST_RV_KEY, &body);
    assert_eq!(verdict(&body, &signature, now), ERROR_STALE_TIMESTAMP);
    let body = revoke_body(TEST_RV_ID, now);
    assert_eq!(
        verdict(&body, &revoke_signature(&TEST_RV_KEY, &body), now),
        "ok"
    );
}

#[tokio::test]
async fn revoke_succeeds_and_sends_millisecond_ts() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        assert_revoke_request(&request);
        let result = verdict(&request.body, &signature_of(&request), now_ms());
        request.respond(200, &[], REVOKED_BODY).await;
        result
    });
    assert_eq!(revoke(&client(), &base, &registration()).await, Ok(()));
    assert_eq!(relay.await.unwrap(), "ok");
}

#[tokio::test]
async fn stale_timestamp_resigns_once_with_server_time() {
    let (listener, base) = bind().await;
    let skew_ms: i64 = 3_600_000;
    let relay = tokio::spawn(async move {
        let first = accept_http(&listener).await;
        let server_time = now_ms() + skew_ms;
        let body = format!(
            r#"{{"error":{{"code":"stale_timestamp","message":"x"}},"server_time":{server_time}}}"#
        );
        first.respond(401, &[], &body).await;
        let second = accept_http(&listener).await;
        assert_revoke_request(&second);
        let parsed: serde_json::Value = serde_json::from_slice(&second.body).unwrap();
        let resigned = verdict(&second.body, &signature_of(&second), server_time);
        second.respond(200, &[], REVOKED_BODY).await;
        (parsed["ts"].as_i64().unwrap() - now_ms(), resigned)
    });
    assert_eq!(revoke(&client(), &base, &registration()).await, Ok(()));
    let (ahead, resigned) = relay.await.unwrap();
    assert!(ahead > skew_ms / 2, "ts corrected by server time");
    assert_eq!(resigned, "ok");
}

#[tokio::test]
async fn bad_signature_and_bad_request_are_final() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let first = accept_http(&listener).await;
        first
            .respond(
                401,
                &[],
                r#"{"error":{"code":"bad_signature","message":"x"}}"#,
            )
            .await;
        let second = accept_http(&listener).await;
        second
            .respond(
                400,
                &[],
                r#"{"error":{"code":"bad_request","message":"x"}}"#,
            )
            .await;
    });
    let error = revoke(&client(), &base, &registration()).await.unwrap_err();
    assert_eq!(error, RevokeError::BadSignature);
    assert!(!error.keeps_old());
    let error = revoke(&client(), &base, &registration()).await.unwrap_err();
    assert_eq!(error, RevokeError::BadRequest);
    assert!(!error.keeps_old());
    relay.await.unwrap();
}

#[tokio::test]
async fn busy_relay_is_retried_then_kept_for_later() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        for _ in 0..REVOKE_MAX_ATTEMPTS {
            let request = accept_http(&listener).await;
            request
                .respond(503, &[(HEADER_RETRY_AFTER, "0".into())], "{}")
                .await;
        }
    });
    let error = revoke(&client(), &base, &registration()).await.unwrap_err();
    assert_eq!(error, RevokeError::Http(HTTP_UNAVAILABLE));
    assert!(error.keeps_old(), "network-ish failures keep rv_secret");
    relay.await.unwrap();
}

#[tokio::test]
async fn unreachable_relay_keeps_old_registration() {
    let (listener, base) = bind().await;
    drop(listener);
    let error = revoke(&client(), &base, &registration()).await.unwrap_err();
    assert!(matches!(error, RevokeError::Network(_)));
    assert!(error.keeps_old());
}

/// 记录回调顺序：失败期间不得出现 `retired`（旧凭据还在）。
#[derive(Default)]
pub(super) struct Journal(pub(super) Mutex<Vec<String>>);

impl ControlHandler for Journal {
    fn current_pair_exp_secs(&self) -> Option<u64> {
        None
    }
    fn device_exists(&self, _: &str) -> bool {
        false
    }
    fn banned(&self, _: &str) -> bool {
        false
    }
    fn accept(&self, _: Arc<Signer>, _: Incoming) {}
    fn on_registered(&self, registration: &Registration) {
        self.0
            .lock()
            .unwrap()
            .push(format!("registered:{}", registration.rv_id));
    }
    fn on_retired(&self, retired: &Registration) {
        self.0
            .lock()
            .unwrap()
            .push(format!("retired:{}", retired.rv_id));
    }
    fn on_status(&self, status: RelayStatus) {
        if let RelayStatus::Retrying { code } | RelayStatus::Stopped { code } = status {
            self.0.lock().unwrap().push(code.into());
        }
    }
}

#[tokio::test]
async fn retire_keeps_old_rv_until_revoke_succeeds() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        accept_http(&listener).await.respond(500, &[], "{}").await;
        accept_http(&listener)
            .await
            .respond(200, &[], REVOKED_BODY)
            .await;
    });
    let journal = Journal::default();
    let mut backoff = Backoff::default();
    retire(&client(), &base, &registration(), &journal, &mut backoff).await;
    relay.await.unwrap();
    assert_eq!(
        *journal.0.lock().unwrap(),
        vec![
            MOBILE_RELAY_REVOKE_FAILED.to_owned(),
            format!("retired:{TEST_RV_ID}")
        ]
    );
}

#[tokio::test]
async fn rv_gone_revokes_then_reregisters_and_stops_on_4003() {
    const NEW_RV: &str = "r_newrv";
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        reject_upgrade(&listener, StatusCode::GONE, None).await;
        let revoke = accept_http(&listener).await;
        assert_revoke_request(&revoke);
        let parsed: serde_json::Value = serde_json::from_slice(&revoke.body).unwrap();
        assert_eq!(parsed["rv_id"], TEST_RV_ID);
        revoke.respond(200, &[], REVOKED_BODY).await;
        let register = accept_http(&listener).await;
        assert_eq!(register.line, format!("POST {PATH_RV_REGISTER} HTTP/1.1"));
        let fresh = format!(
            r#"{{"rv_id":"{NEW_RV}","rv_secret":"{}","kv":1}}"#,
            b64u(&TEST_RV_KEY)
        );
        register.respond(200, &[], &fresh).await;
        let (mut ws, _) = accept_signed(&listener, PATH_RV_HOST).await;
        ws.send(Message::Text(r#"{"t":"revoked"}"#.into()))
            .await
            .unwrap();
        let close = CloseFrame {
            code: CloseCode::from(CLOSE_REVOKED),
            reason: "revoked".into(),
        };
        let _ = ws.send(Message::Close(Some(close))).await;
    });
    let journal = Arc::new(Journal::default());
    let code = run(client(), base, Some(registration()), journal.clone()).await;
    relay.await.unwrap();
    assert_eq!(code, MOBILE_RELAY_REVOKED);
    // 先作废旧 rv、再注册新 rv；收到 revoked 后停止，不再重连。
    assert_eq!(
        *journal.0.lock().unwrap(),
        vec![
            format!("retired:{TEST_RV_ID}"),
            format!("registered:{NEW_RV}"),
            MOBILE_RELAY_REVOKED.to_owned(),
        ]
    );
}
