use std::time::Instant;

use super::*;
use crate::mobile::payload::{PairingPayload, PROTOCOL_VERSION};
use crate::mobile::relay::control;
use crate::mobile::relay::fake_relay::{accept_http, bind, TEST_RV_ID, TEST_RV_KEY};

#[test]
fn relay_follows_the_gates_and_defaults_on() {
    let mut file = CompanionFile {
        enabled: true,
        ..CompanionFile::default()
    };
    assert!(!allowed(&file), "beta gate closed");
    file.beta_enabled = true;
    assert!(allowed(&file));
    file.relay_disabled = true;
    assert!(!allowed(&file));
    file.relay_disabled = false;
    file.enabled = false;
    assert!(!allowed(&file));
}

#[test]
fn relay_url_defaults_and_trims() {
    let mut file = CompanionFile::default();
    assert_eq!(relay_url(&file), DEFAULT_RELAY_URL);
    file.relay_url = Some("  ".into());
    assert_eq!(relay_url(&file), DEFAULT_RELAY_URL);
    file.relay_url = Some("https://relay.example.com/".into());
    assert_eq!(
        relay_url(&file),
        DEFAULT_RELAY_URL,
        "custom override ignored"
    );
}

/// 用户 11-09 定：不再支持自定义中转。升级前账本里存的任何覆盖值都不生效。
#[test]
fn legacy_relay_override_is_ignored() {
    let default_with_slash = format!("{DEFAULT_RELAY_URL}/");
    let default_upper = DEFAULT_RELAY_URL.to_uppercase();
    for legacy in [
        "https://relay.example.com",
        "http://127.0.0.1:9000",
        "not a url",
        default_with_slash.as_str(),
        default_upper.as_str(),
    ] {
        let file = CompanionFile {
            relay_url: Some(legacy.to_owned()),
            ..CompanionFile::default()
        };
        assert_eq!(relay_url(&file), DEFAULT_RELAY_URL, "{legacy}");
    }
}

#[test]
fn accepted_body_carries_a_non_expiring_device_ticket() {
    let mut host = RelayHost::default();
    assert_eq!(accepted_body_for(&host, "dev_a"), serde_json::Value::Null);
    let live = Live {
        url: DEFAULT_RELAY_URL.into(),
        rv_id: TEST_RV_ID.into(),
        key: TEST_RV_KEY,
    };
    host.live = Some(live.clone());
    let body = accepted_body_for(&host, "dev_a");
    assert_eq!(body["rv_id"], TEST_RV_ID);
    assert_eq!(body["url"], DEFAULT_RELAY_URL);
    let ticket = body["ticket"].as_str().unwrap();
    assert_eq!(ticket, device_ticket(&live.key, TEST_RV_ID, "dev_a"));
    assert!(ticket.starts_with("d:dev_a.0."));
    assert!(body["noise_key"].is_null(), "no key loaded yet");
}

/// 短码不带 `k`：桌面 Noise 公钥改随 `pair.accepted.relay.noise_key` 下发，与 v2 码的 `k` 同值。
#[test]
fn accepted_body_carries_the_same_noise_key_as_the_qr_code() {
    let noise_priv = crate::mobile::relay::noise::random_key();
    let host = RelayHost {
        live: Some(Live {
            url: DEFAULT_RELAY_URL.into(),
            rv_id: TEST_RV_ID.into(),
            key: TEST_RV_KEY,
        }),
        noise_pub: Some(public_key(&noise_priv)),
        task: None,
    };
    let body = accepted_body_for(&host, "dev_a");
    let expected = b64u(public_key(&noise_priv).as_slice());
    assert_eq!(body["noise_key"].as_str(), Some(expected.as_str()));
    assert_eq!(expected.len(), 43);
}

fn saved(url: &str) -> RelaySecrets {
    RelaySecrets {
        url: url.into(),
        registration: Registration {
            rv_id: TEST_RV_ID.into(),
            rv_secret: b64u(&TEST_RV_KEY),
            kv: 1,
        },
    }
}

/// 没人调 `mobile_relay_url_set`：升级后内置常量变了，已存 rv 按 base URL 判定为旧凭据，交给控制任务
/// 先在旧地址作废。账本里的覆盖地址已被忽略，不会让 rv 失效。
#[test]
fn credentials_are_isolated_by_base_url() {
    const OLD_DEFAULT: &str = "https://relay-old.example.com";
    let mut file = CompanionFile::default();
    let url = relay_url(&file);
    let (current, stale) = plan_credentials(Some(saved(&url)), &url);
    assert!(current.is_some() && stale.is_none(), "same base keeps rv");
    let (current, stale) = plan_credentials(Some(saved(&format!("{url}/"))), &url);
    assert!(
        current.is_some() && stale.is_none(),
        "trailing slash is the same base"
    );

    let (current, stale) = plan_credentials(Some(saved(OLD_DEFAULT)), &url);
    let stale = stale.expect("constant changed: old rv must be retired");
    assert!(current.is_none(), "new base registers afresh");
    assert_eq!(stale.base, OLD_DEFAULT, "revoke goes to the old base");
    assert_eq!(stale.registration.rv_id, TEST_RV_ID);

    file.relay_url = Some("https://relay.example.com".into());
    let overridden = relay_url(&file);
    assert_eq!(overridden, url, "override ignored");
    let (current, stale) = plan_credentials(Some(saved(&url)), &overridden);
    assert!(
        current.is_some() && stale.is_none(),
        "ignored override keeps the rv"
    );
    assert!(matches!(plan_credentials(None, &url), (None, None)));
}

/// 只把注册结果写进 `live`（与 [`Host::on_registered`] 同一条路径），其余回调空着。
struct Registrar(String);

impl ControlHandler for Registrar {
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
        set_live(&self.0, registration);
    }
    fn on_status(&self, _: RelayStatus) {}
}

fn lan_payload(exp_secs: i64) -> PairingPayload {
    let (relay, noise_key) = qr_fields(exp_secs);
    PairingPayload {
        version: PROTOCOL_VERSION,
        app_id: "app".into(),
        hosts: vec!["192.168.1.2".into()],
        port: 1,
        fingerprint: "fp".into(),
        token: "tok".into(),
        expires_at: exp_secs,
        computer_name: "pc".into(),
        relay,
        noise_key,
    }
}

/// 中转接了连接却迟迟不回注册：出码在上限内返回、码里不带 `r/i/j`；注册随后在后台完成。
#[tokio::test]
async fn silent_relay_does_not_hold_up_the_qr_code() {
    const EXP_SECS: i64 = 1_900_000_000;
    let limit = Duration::from_millis(QR_RELAY_WAIT_MS);
    let (listener, base) = bind().await;
    let (release, released) = tokio::sync::oneshot::channel::<()>();
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        let _ = released.await;
        let fresh = format!(
            r#"{{"rv_id":"{TEST_RV_ID}","rv_secret":"{}","kv":1}}"#,
            b64u(&TEST_RV_KEY)
        );
        request.respond(200, &[], &fresh).await;
        listener
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let handler = Arc::new(Registrar(base.clone()));
    let control = tokio::spawn(control::run(client, base.clone(), None, handler));

    let started = Instant::now();
    assert!(!wait_registered(limit).await, "relay never answered");
    let waited = started.elapsed();
    assert!(
        waited >= limit && waited < limit * 2,
        "returned within the cap: {waited:?}"
    );
    let uri = lan_payload(EXP_SECS).to_uri();
    let parsed = PairingPayload::parse(&uri).expect("uri parses");
    assert!(
        parsed.relay.is_none(),
        "LAN-only code carries no r/i/j: {uri}"
    );

    release.send(()).unwrap();
    assert!(
        wait_registered(limit).await,
        "registration finished in background"
    );
    let relay_fields = lan_payload(EXP_SECS)
        .relay
        .expect("next code carries relay");
    assert_eq!(relay_fields.url, base);
    assert_eq!(relay_fields.rv_id, TEST_RV_ID);

    control.abort();
    drop(relay.await.unwrap());
    state().live = None;
}
