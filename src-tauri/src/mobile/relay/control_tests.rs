use std::sync::Mutex;

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

use super::*;
use crate::mobile::relay::codes::{
    MOBILE_RELAY_BAD_SIGNATURE, MOBILE_RELAY_BANNED, MOBILE_RELAY_REPLACED,
};
use crate::mobile::relay::constants::{CLOSE_REVOKED, MAX_BAD_SIGNATURE_STREAK};
use crate::mobile::relay::dial::DialError;
use crate::mobile::relay::fake_relay::{accept_signed, bind, reject_unauthorized, signer};

const CODE_EXP_SECS: u64 = 2_000_000_000;

#[derive(Default)]
struct Mock {
    pair_exp_secs: Option<u64>,
    devices: Vec<String>,
    banned: Vec<String>,
    accepted: Mutex<Vec<Incoming>>,
    statuses: Mutex<Vec<RelayStatus>>,
}

impl ControlHandler for Mock {
    fn current_pair_exp_secs(&self) -> Option<u64> {
        self.pair_exp_secs
    }
    fn device_exists(&self, device_id: &str) -> bool {
        self.devices.iter().any(|id| id == device_id)
    }
    fn banned(&self, addr: &str) -> bool {
        self.banned.iter().any(|a| a == addr)
    }
    fn accept(&self, _signer: Arc<Signer>, incoming: Incoming) {
        self.accepted.lock().unwrap().push(incoming);
    }
    fn on_registered(&self, _registration: &Registration) {}
    fn on_status(&self, status: RelayStatus) {
        self.statuses.lock().unwrap().push(status);
    }
}

fn gate(incoming_exp_ms: Option<u64>, current: Option<u64>) -> Gate {
    Gate {
        incoming_exp_ms,
        current_pair_exp_secs: current,
        device_exists: false,
        banned: false,
    }
}

#[test]
fn pair_exp_is_compared_in_milliseconds() {
    let ms = CODE_EXP_SECS * MS_PER_SEC;
    let pair = IncomingTag::Pair;
    assert_eq!(
        decide(&pair, gate(Some(ms), Some(CODE_EXP_SECS))),
        Verdict::Accept
    );
    // 秒值构造的 incoming 必须被拒：中转发的是毫秒。
    assert_eq!(
        decide(&pair, gate(Some(CODE_EXP_SECS), Some(CODE_EXP_SECS))),
        Verdict::Reject
    );
    // 旧码（上一张的 exp）与无码。
    assert_eq!(
        decide(&pair, gate(Some(ms - MS_PER_SEC), Some(CODE_EXP_SECS))),
        Verdict::Reject
    );
    assert_eq!(decide(&pair, gate(Some(ms), None)), Verdict::Reject);
    assert_eq!(
        decide(&pair, gate(None, Some(CODE_EXP_SECS))),
        Verdict::Reject
    );
    let banned = Gate {
        banned: true,
        ..gate(Some(ms), Some(CODE_EXP_SECS))
    };
    assert_eq!(decide(&pair, banned), Verdict::Reject);
}

#[test]
fn device_tags_need_existing_device_and_unbanned_addr() {
    let device = IncomingTag::parse("d:dev_1").unwrap();
    assert_eq!(device, IncomingTag::Device("dev_1".into()));
    let ok = Gate {
        device_exists: true,
        ..gate(Some(0), None)
    };
    assert_eq!(decide(&device, ok), Verdict::Accept);
    assert_eq!(decide(&device, gate(Some(0), None)), Verdict::Reject);
    assert_eq!(
        decide(&device, Gate { banned: true, ..ok }),
        Verdict::Reject
    );
    assert_eq!(IncomingTag::parse("d:"), None);
    assert_eq!(IncomingTag::parse("other"), None);
}

#[test]
fn close_codes_and_dial_errors_map_to_exits() {
    assert_eq!(
        exit_for_close(Some(4003)),
        ControlExit::Stop(MOBILE_RELAY_REVOKED)
    );
    assert_eq!(
        exit_for_close(Some(4009)),
        ControlExit::Stop(MOBILE_RELAY_REPLACED)
    );
    assert_eq!(exit_for_close(Some(1012)), ControlExit::Restart);
    assert_eq!(exit_for_close(Some(1001)), ControlExit::Immediate);
    assert_eq!(exit_for_close(Some(1011)), ControlExit::Backoff);
    assert_eq!(exit_for_close(None), ControlExit::Backoff);
    let gone = DialError::Http {
        status: 410,
        server_time: None,
    };
    assert_eq!(exit_for_dial(&gone, 0), ControlExit::ReRegister);
    let unauthorized = DialError::Http {
        status: 401,
        server_time: None,
    };
    assert_eq!(exit_for_dial(&unauthorized, 2), ControlExit::Backoff);
    assert_eq!(
        exit_for_dial(&unauthorized, MAX_BAD_SIGNATURE_STREAK),
        ControlExit::Stop(MOBILE_RELAY_BAD_SIGNATURE)
    );
    assert_eq!(exit_for_dial(&DialError::Timeout, 0), ControlExit::Backoff);
    // 封禁（v0.3 §14.3）：不重连；凭据是否保留由 relay_host 只认 REVOKED 决定。
    assert_eq!(
        exit_for_close(Some(4013)),
        ControlExit::Stop(MOBILE_RELAY_BANNED)
    );
    let forbidden = DialError::Http {
        status: 403,
        server_time: None,
    };
    assert_eq!(
        exit_for_dial(&forbidden, 0),
        ControlExit::Stop(MOBILE_RELAY_BANNED)
    );
}

#[test]
fn on_text_rejects_stale_pair_accepts_current_and_stops_on_revoked() {
    let signer = Arc::new(signer("http://127.0.0.1:9"));
    let mock = Mock {
        pair_exp_secs: Some(CODE_EXP_SECS),
        ..Mock::default()
    };
    let stale = format!(
        r#"{{"t":"incoming","sid":"s_1","tag":"pair","addr":"1.2.3.4","exp":{}}}"#,
        (CODE_EXP_SECS - 1) * MS_PER_SEC
    );
    let reply = on_text(&stale, &signer, &mock).unwrap().expect("reject");
    let parsed: serde_json::Value = serde_json::from_str(&reply).unwrap();
    assert_eq!(
        (parsed["t"].as_str(), parsed["sid"].as_str()),
        (Some(MSG_REJECT), Some("s_1"))
    );
    let current = format!(
        r#"{{"t":"incoming","sid":"s_2","tag":"pair","addr":"1.2.3.4","exp":{}}}"#,
        CODE_EXP_SECS * MS_PER_SEC
    );
    assert_eq!(on_text(&current, &signer, &mock).unwrap(), None);
    let accepted = mock.accepted.lock().unwrap().clone();
    assert_eq!(
        accepted,
        vec![Incoming {
            sid: "s_2".into(),
            tag: IncomingTag::Pair,
            addr: "1.2.3.4".into()
        }]
    );
    let unknown = r#"{"t":"incoming","sid":"s_3","tag":"d:ghost","exp":0}"#;
    assert!(on_text(unknown, &signer, &mock).unwrap().is_some());
    assert_eq!(on_text(r#"{"t":"pong"}"#, &signer, &mock).unwrap(), None);
    assert_eq!(on_text("not json", &signer, &mock).unwrap(), None);
    assert_eq!(
        on_text(r#"{"t":"revoked"}"#, &signer, &mock),
        Err(ControlExit::Stop(MOBILE_RELAY_REVOKED))
    );
}

#[tokio::test]
async fn host_once_replies_reject_then_stops_on_4003() {
    let (listener, base) = bind().await;
    let relay = tokio::spawn(async move {
        let (mut ws, _) = accept_signed(&listener, PATH_RV_HOST).await;
        let incoming = r#"{"t":"incoming","sid":"s_9","tag":"pair","addr":"5.6.7.8","exp":1000}"#;
        ws.send(Message::Text(incoming.into())).await.unwrap();
        let reply = loop {
            if let Message::Text(text) = ws.next().await.unwrap().unwrap() {
                break text;
            }
        };
        let close = CloseFrame {
            code: CloseCode::from(CLOSE_REVOKED),
            reason: "revoked".into(),
        };
        ws.send(Message::Close(Some(close))).await.unwrap();
        let _ = ws.next().await;
        reply
    });
    let signer = Arc::new(signer(&base));
    let mock = Mock::default();
    let (exit, stable) = host_once(&signer, &mock).await;
    assert_eq!(exit, ControlExit::Stop(MOBILE_RELAY_REVOKED));
    assert!(!stable);
    assert_eq!(
        mock.statuses.lock().unwrap().first(),
        Some(&RelayStatus::Online)
    );
    let reply: serde_json::Value = serde_json::from_str(&relay.await.unwrap()).unwrap();
    assert_eq!(reply["sid"], "s_9");
    assert!(mock.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn unauthorized_upgrade_resyncs_clock_and_retries_once() {
    let (listener, base) = bind().await;
    let skew_ms: i64 = 3_600_000;
    let relay = tokio::spawn(async move {
        reject_unauthorized(&listener, crate::mobile::relay::dial::now_ms() + skew_ms).await;
        let (_ws, ts) = accept_signed(&listener, PATH_RV_HOST).await;
        ts
    });
    let signer = signer(&base);
    let params = [(PARAM_RV_ID, signer.rv_id())];
    let ws = signer
        .connect(PATH_RV_HOST, &params, CONTROL_MAX_MESSAGE)
        .await;
    assert!(ws.is_ok());
    let retried_ts = relay.await.unwrap();
    // 重签用的是校时后的时间：比本机时钟快约 1 小时。
    assert!(retried_ts - crate::mobile::relay::dial::now_ms() > skew_ms / 2);
    assert_eq!(signer.bad_signature_streak(), 0);
}

#[tokio::test]
async fn run_stops_immediately_on_invalid_url() {
    let handler: Arc<Mock> = Arc::new(Mock::default());
    let code = run(
        reqwest::Client::new(),
        "ftp://x".into(),
        None,
        handler.clone(),
    )
    .await;
    assert_eq!(code, MOBILE_RELAY_URL_INVALID);
    assert_eq!(
        handler.statuses.lock().unwrap().last(),
        Some(&RelayStatus::Stopped {
            code: MOBILE_RELAY_URL_INVALID
        })
    );
}
