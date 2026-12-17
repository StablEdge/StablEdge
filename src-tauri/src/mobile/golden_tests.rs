//! 金样回放（relay-golden/relay-test-2026-10-31.md）：假中转上跑 pair → d: 重连 → 4001 后再重连。
//!
//! 控制连接、入场门槛、accept + Noise、记录分片、Link、令牌、挑战应答都是真实实现；
//! 桌面编排见 [`super::golden_desk`]（真实编排要宿主上下文里的 `AppState`，单测进程里没有）。
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use super::golden_desk::{Desk, DeskHost, CAUSE_REPLACED};
use super::protocol::{types, Frame};
use super::relay::constants::{MSG_REJECT, MS_PER_SEC, PATH_RV_HOST};
use super::relay::control::{host_once, ControlExit};
use super::relay::fake_relay::{accept_signed, bind, signer, ServerWs};
use super::relay::golden_phone::{golden, join, Golden, PhoneState, Step, D2P, P2D};
use super::relay::noise::{public_key, random_key};

const PHONE_ADDR: &str = "198.51.100.7";
const CLOSE_NORMAL: u16 = 1000;
const CLOSE_PEER_GONE: u16 = 4001;
const WAIT: Duration = Duration::from_secs(10);

fn incoming(sid: &str, tag: &str, exp_ms: u64) -> Message {
    let body = serde_json::json!({ "t": "incoming", "sid": sid, "tag": tag, "addr": PHONE_ADDR, "exp": exp_ms });
    Message::Text(body.to_string())
}

async fn next_text(ctrl: &mut ServerWs) -> String {
    loop {
        if let Message::Text(text) = ctrl.next().await.expect("ctrl open").expect("ctrl ok") {
            return text;
        }
    }
}

/// 中转把 incoming 交给桌面后必须收到同 sid 的 reject，且桌面没有拨 accept。
async fn expect_reject(ctrl: &mut ServerWs, message: Message, sid: &str) {
    ctrl.send(message).await.unwrap();
    let reply: serde_json::Value = serde_json::from_str(&next_text(ctrl).await).unwrap();
    assert_eq!(
        (reply["t"].as_str(), reply["sid"].as_str()),
        (Some(MSG_REJECT), Some(sid))
    );
}

async fn ended(rx: &mut mpsc::UnboundedReceiver<(String, String)>, sid: &str) -> String {
    let (who, cause) = tokio::time::timeout(WAIT, rx.recv())
        .await
        .expect("ended")
        .expect("open");
    assert_eq!(who, sid);
    cause
}

fn step(dir: &str, kind: &str) -> Step {
    Step {
        dir: dir.into(),
        kind: kind.into(),
        bytes: 0,
    }
}

fn p2d_kinds(steps: &[Step]) -> Vec<String> {
    steps
        .iter()
        .filter(|s| s.dir == P2D)
        .map(|s| s.kind.clone())
        .collect()
}

#[test]
fn fixture_is_redacted_and_ordered() {
    let Golden {
        device_id,
        pair,
        device,
        reconnect,
    } = golden();
    assert_eq!(device_id, "dev_PHONE");
    assert_eq!((pair.tag.as_str(), pair.close), ("pair", CLOSE_NORMAL));
    for session in [&device, &reconnect] {
        assert_eq!(session.tag, format!("d:{device_id}"));
        assert_eq!(session.close, CLOSE_PEER_GONE);
        let kinds: Vec<&str> = session.handshake.iter().map(|s| s.kind.as_str()).collect();
        assert_eq!(
            kinds,
            [
                types::AUTH_HELLO,
                types::AUTH_CHALLENGE,
                types::AUTH_RESPONSE,
                types::AUTH_OK
            ]
        );
    }
    let raw = include_str!("../../tests/fixtures/relay/golden-relay-test-2026-10-31.json");
    for secret_field in [
        "\"device_secret\"",
        "\"ticket\"",
        "\"rv_id\"",
        "\"k\"",
        "\"token\"",
    ] {
        assert!(!raw.contains(secret_field), "fixture leaks {secret_field}");
    }
}

#[tokio::test]
async fn golden_pair_reconnect_and_peer_gone_replay() {
    let g = golden();
    let (listener, base) = bind().await;
    let mut handles = Desk::start();
    let desk = handles.desk.clone();
    let desk_pub = public_key(&desk.noise_priv);
    let phone_static = random_key();
    let host = tokio::spawn(async move {
        let signer = Arc::new(signer(&base));
        host_once(&signer, &DeskHost(desk)).await.0
    });
    let desk = handles.desk.clone();
    let (mut ctrl, _) = accept_signed(&listener, PATH_RV_HOST).await;
    let code = desk.issue_short();
    let exp_ms = u64::try_from(code.expires_at).unwrap() * MS_PER_SEC;

    // incoming 门槛：上一张码、秒值 exp、未知设备一律 reject，不拨 accept。
    expect_reject(
        &mut ctrl,
        incoming("s_old", "pair", exp_ms - MS_PER_SEC),
        "s_old",
    )
    .await;
    expect_reject(
        &mut ctrl,
        incoming("s_secs", "pair", exp_ms / MS_PER_SEC),
        "s_secs",
    )
    .await;
    expect_reject(&mut ctrl, incoming("s_ghost", "d:dev_ghost", 0), "s_ghost").await;

    // 会话 1：pair（拿短码的 16 字节令牌）。pair.pending 之后静候，用户允许前不得发 pair.accepted。
    ctrl.send(incoming("s_pair", &g.pair.tag, exp_ms))
        .await
        .unwrap();
    let mut phone1 = join(&listener, phone_static, desk_pub).await;
    let mut state = PhoneState {
        token: code.short_token.clone(),
        device_id: String::new(),
        secret: String::new(),
        nonce: String::new(),
        decision: true,
        allow: handles.allow.clone(),
    };
    let got = state.walk(&mut phone1, &g.pair.handshake, &|_| {}).await;
    let accepted = got.last().expect("pair.accepted");
    let ticket = accepted.body["relay"]["ticket"].as_str().expect("ticket");
    assert!(ticket.starts_with(&format!("d:{}.0.", state.device_id)));
    let frontend = |sid: &'static str| {
        let desk = desk.clone();
        move |frame: Frame| desk.push(sid, frame)
    };
    state
        .walk(&mut phone1, &g.pair.script, &frontend("s_pair"))
        .await;
    assert_eq!(desk.offered_exp(), None, "the code is spent once allowed");

    // 会话 2：d: 票据重连（exp=0，同一把手机静态公钥）。auth.ok 后 pair 会话由桌面以 1000 关闭。
    let tag = format!("d:{}", state.device_id);
    ctrl.send(incoming("s_dev", &tag, 0)).await.unwrap();
    let mut phone2 = join(&listener, phone_static, desk_pub).await;
    state.walk(&mut phone2, &g.device.handshake, &|_| {}).await;
    assert_eq!(phone1.closed_by_desktop().await, Some(CLOSE_NORMAL));
    assert_eq!(ended(&mut handles.ended, "s_pair").await, CAUSE_REPLACED);
    assert_eq!(desk.inbound("s_pair"), p2d_kinds(&g.pair.script));
    state
        .walk(&mut phone2, &g.device.script, &frontend("s_dev"))
        .await;
    phone2.close(g.device.close).await;
    assert_ne!(ended(&mut handles.ended, "s_dev").await, CAUSE_REPLACED);
    assert_eq!(desk.inbound("s_dev"), p2d_kinds(&g.device.script));
    assert!(
        desk.has_device(&state.device_id),
        "4001 peer_gone must not revoke the device"
    );

    // 会话 3：断线后自动重连，与会话 2 相同；结束时中转以 1000 关闭，同样不吊销。
    ctrl.send(incoming("s_re", &tag, 0)).await.unwrap();
    let mut phone3 = join(&listener, phone_static, desk_pub).await;
    state
        .walk(&mut phone3, &g.reconnect.handshake, &|_| {})
        .await;
    state
        .walk(&mut phone3, &g.reconnect.script, &frontend("s_re"))
        .await;
    phone3.close(CLOSE_NORMAL).await;
    ended(&mut handles.ended, "s_re").await;
    assert_eq!(desk.inbound("s_re"), p2d_kinds(&g.reconnect.script));
    assert!(
        desk.has_device(&state.device_id),
        "1000 must not revoke the device"
    );

    // 同一个 token 第二次 pair.hello：被拒（新码在门槛放行，旧 token 对不上）。
    let replay_code = desk.issue();
    let replay_ms = u64::try_from(replay_code.expires_at).unwrap() * MS_PER_SEC;
    ctrl.send(incoming("s_replay", "pair", replay_ms))
        .await
        .unwrap();
    let mut replay = join(&listener, random_key(), desk_pub).await;
    let hello = Frame::new(
        types::PAIR_HELLO,
        serde_json::json!({ "token": code.token }),
    );
    replay.send(&hello).await;
    assert_eq!(
        replay
            .expect(types::PAIR_REJECTED)
            .await
            .str_field("reason"),
        Some("token_invalid")
    );
    assert_eq!(replay.closed_by_desktop().await, Some(CLOSE_NORMAL));
    ended(&mut handles.ended, "s_replay").await;

    // 本机用户拒绝：pair.pending → pair.rejected，码恢复可用，不建设备。
    let deny_code = desk.issue();
    let deny_ms = u64::try_from(deny_code.expires_at).unwrap() * MS_PER_SEC;
    ctrl.send(incoming("s_deny", "pair", deny_ms))
        .await
        .unwrap();
    let mut denied = join(&listener, random_key(), desk_pub).await;
    let mut deny_state = PhoneState {
        token: deny_code.token.clone(),
        decision: false,
        ..state.clone_ids()
    };
    let steps = [
        step(P2D, types::PAIR_HELLO),
        step(D2P, types::PAIR_PENDING),
        step(D2P, types::PAIR_REJECTED),
    ];
    let got = deny_state.walk(&mut denied, &steps, &|_| {}).await;
    assert_eq!(
        got.last().and_then(|f| f.str_field("reason")),
        Some("denied")
    );
    assert_eq!(desk.offered_exp(), Some(deny_code.expires_at));
    ended(&mut handles.ended, "s_deny").await;

    // d: 会话 auth 失败：换了手机静态公钥 → auth.failed(revoked)；MAC 不对 → auth.failed(bad_mac)。不透传。
    ctrl.send(incoming("s_key", &tag, 0)).await.unwrap();
    let mut stranger = join(&listener, random_key(), desk_pub).await;
    let auth_hello = Frame::new(
        types::AUTH_HELLO,
        serde_json::json!({ "device_id": state.device_id }),
    );
    stranger.send(&auth_hello).await;
    assert_eq!(
        stranger
            .expect(types::AUTH_FAILED)
            .await
            .str_field("reason"),
        Some("revoked")
    );
    ended(&mut handles.ended, "s_key").await;
    ctrl.send(incoming("s_mac", &tag, 0)).await.unwrap();
    let mut forger = join(&listener, phone_static, desk_pub).await;
    let mut forged = PhoneState {
        secret: super::auth::random_b64(super::auth::SECRET_BYTES),
        ..state.clone_ids()
    };
    let steps = [
        step(P2D, types::AUTH_HELLO),
        step(D2P, types::AUTH_CHALLENGE),
        step(P2D, types::AUTH_RESPONSE),
    ];
    forged.walk(&mut forger, &steps, &|_| {}).await;
    assert_eq!(
        forger.expect(types::AUTH_FAILED).await.str_field("reason"),
        Some("bad_mac")
    );
    ended(&mut handles.ended, "s_mac").await;
    assert!(desk.inbound("s_key").is_empty() && desk.inbound("s_mac").is_empty());
    assert!(desk.has_device(&state.device_id));

    let close = CloseFrame {
        code: CloseCode::from(CLOSE_NORMAL),
        reason: "".into(),
    };
    ctrl.send(Message::Close(Some(close))).await.unwrap();
    let _ = ctrl.next().await;
    assert_eq!(
        tokio::time::timeout(WAIT, host).await.unwrap().unwrap(),
        ControlExit::Backoff
    );
}
