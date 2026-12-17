//! 凭据按 base URL 隔离：旧地址退役（含超限放弃）→ 新地址注册，不经 `mobile_relay_url_set`。
use std::sync::Arc;

use futures_util::SinkExt;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use super::tests::{assert_revoke_request, client, registration, Journal, REVOKED_BODY};
use super::*;
use crate::mobile::relay::codes::{MOBILE_RELAY_REVOKED, MOBILE_RELAY_REVOKE_FAILED};
use crate::mobile::relay::constants::{CLOSE_REVOKED, PATH_RV_HOST, PATH_RV_REGISTER};
use crate::mobile::relay::fake_relay::{accept_http, accept_signed, bind, TEST_RV_ID, TEST_RV_KEY};
use crate::mobile::relay::sign::b64u;

const NEW_RV: &str = "r_newbase";
/// 测试里的退避从 1 ms 起，多轮重试不真睡。
const FAST_BACKOFF_MS: u64 = 1;
const HTTP_INTERNAL_ERROR: u16 = 500;

fn fast_backoff() -> Backoff {
    Backoff::starting_at(FAST_BACKOFF_MS)
}

fn stale_at(base: &str) -> Stale {
    Stale {
        base: base.to_owned(),
        registration: registration(),
    }
}

/// 旧中转：先回 `failures` 次 500，再（`then_ok` 时）回一次作废成功；每条都核对是作废旧 rv。
fn old_relay(listener: TcpListener, failures: u32, then_ok: bool) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        for _ in 0..failures {
            let request = accept_http(&listener).await;
            assert_revoke_request(&request);
            request.respond(HTTP_INTERNAL_ERROR, &[], "{}").await;
        }
        if then_ok {
            let request = accept_http(&listener).await;
            assert_revoke_request(&request);
            let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
            assert_eq!(body["rv_id"], TEST_RV_ID);
            request.respond(200, &[], REVOKED_BODY).await;
        }
    })
}

/// 新中转：收到的第一条必须是注册（不是作废），随后控制连接收到 revoked 结束本次运行。
fn new_relay(listener: TcpListener) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let register = accept_http(&listener).await;
        assert_eq!(register.line, format!("POST {PATH_RV_REGISTER} HTTP/1.1"));
        let fresh = format!(
            r#"{{"rv_id":"{NEW_RV}","rv_secret":"{}","kv":1}}"#,
            b64u(&TEST_RV_KEY)
        );
        register.respond(200, &[], &fresh).await;
        let (mut ws, _) = accept_signed(&listener, PATH_RV_HOST).await;
        let close = CloseFrame {
            code: CloseCode::from(CLOSE_REVOKED),
            reason: "revoked".into(),
        };
        let _ = ws.send(Message::Close(Some(close))).await;
    })
}

#[tokio::test]
async fn retire_gives_up_after_the_cap_and_drops_old_rv() {
    let (listener, base) = bind().await;
    let relay = old_relay(listener, RETIRE_MAX_ATTEMPTS, false);
    let journal = Journal::default();
    let mut backoff = fast_backoff();
    retire(&client(), &base, &registration(), &journal, &mut backoff).await;
    relay.await.unwrap();
    let failed = usize::try_from(RETIRE_MAX_ATTEMPTS - 1).unwrap();
    let mut expected = vec![MOBILE_RELAY_REVOKE_FAILED.to_owned(); failed];
    expected.push(format!("retired:{TEST_RV_ID}"));
    assert_eq!(*journal.0.lock().unwrap(), expected);
}

#[tokio::test]
async fn changed_base_revokes_on_old_then_registers_on_new() {
    let (old_listener, old_base) = bind().await;
    let (new_listener, new_base) = bind().await;
    let old = old_relay(old_listener, 1, true);
    let new = new_relay(new_listener);
    let journal = Arc::new(Journal::default());
    let mut backoff = fast_backoff();
    let code = run_isolated(
        client(),
        new_base,
        Some(stale_at(&old_base)),
        None,
        journal.clone(),
        &mut backoff,
    )
    .await;
    old.await.unwrap();
    new.await.unwrap();
    assert_eq!(code, MOBILE_RELAY_REVOKED);
    assert_eq!(
        *journal.0.lock().unwrap(),
        vec![
            MOBILE_RELAY_REVOKE_FAILED.to_owned(),
            format!("retired:{TEST_RV_ID}"),
            format!("registered:{NEW_RV}"),
            MOBILE_RELAY_REVOKED.to_owned(),
        ]
    );
}

#[tokio::test]
async fn unreachable_old_base_is_abandoned_then_new_base_registers() {
    let (old_listener, old_base) = bind().await;
    let (new_listener, new_base) = bind().await;
    let old = old_relay(old_listener, RETIRE_MAX_ATTEMPTS, false);
    let new = new_relay(new_listener);
    let journal = Arc::new(Journal::default());
    let mut backoff = fast_backoff();
    let code = run_isolated(
        client(),
        new_base,
        Some(stale_at(&old_base)),
        None,
        journal.clone(),
        &mut backoff,
    )
    .await;
    old.await.unwrap();
    new.await.unwrap();
    assert_eq!(code, MOBILE_RELAY_REVOKED);
    let entries = journal.0.lock().unwrap().clone();
    let retired = entries
        .iter()
        .position(|entry| *entry == format!("retired:{TEST_RV_ID}"))
        .expect("old rv dropped after the cap");
    let registered = entries
        .iter()
        .position(|entry| *entry == format!("registered:{NEW_RV}"))
        .expect("new base registered");
    assert!(
        retired < registered,
        "old credentials cleared before registering: {entries:?}"
    );
    assert_eq!(
        entries[..retired].len(),
        usize::try_from(RETIRE_MAX_ATTEMPTS - 1).unwrap()
    );
}
