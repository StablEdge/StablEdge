use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

use super::*;
use crate::mobile::relay::constants::NOISE_BINDING_PREFIX;
use crate::mobile::relay::fake_relay::{accept_signed, bind, signer, ServerWs, TEST_RV_ID};
use crate::mobile::relay::noise::tests::Initiator;
use crate::mobile::relay::noise::{public_key, random_key};

const SID: &str = "s_testsid";

async fn next_binary(ws: &mut ServerWs) -> Vec<u8> {
    loop {
        match ws.next().await.expect("open").expect("ok") {
            Message::Binary(bytes) => return bytes,
            Message::Close(_) => panic!("closed"),
            _ => {}
        }
    }
}

#[tokio::test]
async fn accept_waits_ready_handshakes_and_carries_frames_both_ways() {
    let (listener, base) = bind().await;
    let desktop_static = random_key();
    let phone_static = random_key();
    let desktop_pub = public_key(&desktop_static);
    let phone = tokio::spawn(async move {
        let (mut ws, _) = accept_signed(&listener, PATH_RV_ACCEPT).await;
        ws.send(Message::Text(r#"{"t":"ready","sid":"s_testsid"}"#.into()))
            .await
            .unwrap();
        let mut initiator = Initiator::new(
            phone_static,
            random_key(),
            desktop_pub,
            &prologue(TEST_RV_ID),
        );
        ws.send(Message::Binary(initiator.write_message_1(b"{}")))
            .await
            .unwrap();
        let msg2 = next_binary(&mut ws).await;
        let (payload, mut send, mut recv, h) = initiator.read_message_2(&msg2);
        assert_eq!(payload, NOISE_MSG2_PAYLOAD);
        let first = recv
            .decrypt_with_ad(&[], &next_binary(&mut ws).await)
            .unwrap();
        assert_eq!(first, b"\x01{\"type\":\"pong\"}");
        let sealed = send
            .encrypt_with_ad(&[], b"\x01{\"type\":\"ping\"}")
            .unwrap();
        ws.send(Message::Binary(sealed)).await.unwrap();
        ws.send(Message::Close(None)).await.unwrap();
        h
    });
    let signer = signer(&base);
    let mut channel = accept(&signer, SID, desktop_static).await.expect("accept");
    assert_eq!(channel.remote_static(), public_key(&phone_static));
    channel.send_frame(br#"{"type":"pong"}"#).await.unwrap();
    assert_eq!(channel.recv_frame().await.unwrap(), br#"{"type":"ping"}"#);
    assert!(matches!(
        channel.recv_frame().await,
        Err(SessionError::Closed)
    ));
    let h = phone.await.unwrap();
    assert_eq!(
        channel.binding(),
        format!("{NOISE_BINDING_PREFIX}{}", b64u(&h))
    );
}

#[tokio::test]
async fn binary_before_ready_is_a_protocol_error() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let (mut ws, _) = accept_signed(&listener, PATH_RV_ACCEPT).await;
        ws.send(Message::Binary(vec![1, 2, 3])).await.unwrap();
        let _ = ws.next().await;
    });
    let error = accept(&signer(&base), SID, random_key())
        .await
        .err()
        .expect("error");
    assert!(matches!(error, SessionError::Protocol(_)));
    assert!(error.counts_as_failure());
    relay.await.unwrap();
}

#[tokio::test]
async fn garbage_msg1_fails_noise_and_counts_as_failure() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let (mut ws, _) = accept_signed(&listener, PATH_RV_ACCEPT).await;
        ws.send(Message::Text(r#"{"t":"ready"}"#.into()))
            .await
            .unwrap();
        ws.send(Message::Binary(vec![9u8; 96])).await.unwrap();
        let _ = ws.next().await;
    });
    let error = accept(&signer(&base), SID, random_key())
        .await
        .err()
        .expect("error");
    assert!(matches!(error, SessionError::Noise(_)));
    assert!(error.counts_as_failure());
    relay.await.unwrap();
}

#[tokio::test]
async fn closed_before_ready_is_not_counted() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let (mut ws, _) = accept_signed(&listener, PATH_RV_ACCEPT).await;
        ws.close(None).await.unwrap();
    });
    let error = accept(&signer(&base), SID, random_key())
        .await
        .err()
        .expect("error");
    assert!(matches!(error, SessionError::Closed));
    assert!(!error.counts_as_failure());
    relay.await.unwrap();
}
