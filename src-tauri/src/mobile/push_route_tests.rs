use super::*;
use crate::mobile::devices::MobileDevice;
use crate::mobile::push_revoke::detach;
use crate::mobile::relay::push_kind::PushKind;
use crate::mobile::relay::sign::b64u;

const DEVICE: &str = "dev_route";
const PUSH_ID: &str = "p_routeroutero_uteroute1";
/// 白名单只有内置地址：token 夹具报的中转必须是它，否则直接被拒收。
const RELAY: &str = DEFAULT_RELAY_URL;
/// 不在白名单里的中转。
const FOREIGN_RELAY: &str = "https://relay.example.test";

fn token_body() -> serde_json::Value {
    let mut body = serde_json::json!({});
    body[FIELD_PUSH_ID] = PUSH_ID.into();
    body[FIELD_PUSH_SECRET] = b64u(&[4u8; 32]).into();
    body[FIELD_RELAY_URL] = format!("{RELAY}/").into();
    body[FIELD_ENV] = ENV_PRODUCTION.into();
    body[FIELD_KV] = 1.into();
    body
}

fn paired() -> (CompanionFile, SecretBundle) {
    let mut file = CompanionFile::default();
    file.add(MobileDevice {
        device_id: DEVICE.into(),
        name: "p".into(),
        model: "m".into(),
        os: "o".into(),
        paired_at: 1,
        last_seen_at: 1,
    })
    .unwrap();
    let mut bundle = SecretBundle::default();
    bundle.devices.insert(DEVICE.into(), b64u(&[5u8; 32]));
    (file, bundle)
}

fn notice() -> Notice {
    Notice {
        kind: PushKind::Done,
        title: "t".into(),
        body: "b".into(),
        conversation_id: None,
        need_id: None,
        item_id: None,
        group: None,
        app_id: None,
    }
}

fn route_to(relay_url: &str) -> RelayRoute {
    let (mut handle, push_secret) = parse_relay_token(&token_body()).unwrap();
    handle.relay_url = relay_url.to_owned();
    RelayRoute {
        device_id: DEVICE.into(),
        handle,
        push_secret,
        device_secret: b64u(&[5u8; 32]),
        inbox: false,
    }
}

#[test]
fn relay_token_is_parsed_and_normalized() {
    assert_eq!(PUSH_ID.len(), PUSH_ID_LEN);
    let mut body = token_body();
    body[FIELD_RELAY_URL] = format!("{DEFAULT_RELAY_URL}/").into();
    let (handle, secret) = parse_relay_token(&body).expect("valid");
    assert_eq!(handle.push_id, PUSH_ID);
    assert_eq!(
        handle.relay_url, DEFAULT_RELAY_URL,
        "trailing slash dropped"
    );
    assert_eq!(handle.env, ENV_PRODUCTION);
    assert_eq!(handle.kv, 1);
    assert_eq!(secret, b64u(&[4u8; 32]));
}

#[test]
fn malformed_relay_tokens_are_rejected() {
    let cases: [(&str, serde_json::Value); 5] = [
        (FIELD_PUSH_ID, "p_short".into()),
        (FIELD_PUSH_SECRET, "not-a-key".into()),
        (FIELD_RELAY_URL, "ftp://relay.example.test".into()),
        (FIELD_ENV, "dev".into()),
        (FIELD_KV, (-1).into()),
    ];
    for (field, value) in cases {
        let mut body = token_body();
        body[field] = value;
        assert!(parse_relay_token(&body).is_none(), "{field}");
    }
}

#[test]
fn only_paired_devices_with_both_secrets_route_via_relay() {
    let (mut file, mut bundle) = paired();
    let (handle, secret) = parse_relay_token(&token_body()).unwrap();
    file.relay_push.insert(DEVICE.into(), handle.clone());
    assert!(
        relay_routes(&file, &bundle).is_empty(),
        "no push_secret yet"
    );
    bundle.push_secrets.insert(DEVICE.into(), secret.clone());
    let routes = relay_routes(&file, &bundle);
    assert_eq!(routes.len(), 1);
    assert_eq!(routes[0].handle, handle);
    assert!(!routes[0].inbox, "never declared counts as no");
    file.inbox_caps.insert(DEVICE.into());
    assert!(relay_routes(&file, &bundle)[0].inbox);

    file.relay_push.insert("ghost".into(), handle.clone());
    bundle.push_secrets.insert("ghost".into(), secret.clone());
    assert_eq!(
        relay_routes(&file, &bundle).len(),
        1,
        "unpaired ids ignored"
    );

    let detached = detach(&file, &mut bundle, DEVICE).expect("handle");
    assert_eq!(detached, (handle, secret));
    assert!(!bundle.push_secrets.contains_key(DEVICE));
    assert!(detach(&file, &mut bundle, DEVICE).is_none());
}

/// 不在白名单的中转（含 loopback mock、子域、http）：解析时整条拒收。
#[test]
fn relay_tokens_for_foreign_relays_are_rejected() {
    let subdomain = DEFAULT_RELAY_URL.replacen("://", "://evil.", 1);
    let plain_http = DEFAULT_RELAY_URL.replacen("https://", "http://", 1);
    for foreign in [
        FOREIGN_RELAY,
        "http://127.0.0.1:9000",
        subdomain.as_str(),
        plain_http.as_str(),
    ] {
        let mut body = token_body();
        body[FIELD_RELAY_URL] = foreign.into();
        assert!(parse_relay_token(&body).is_none(), "{foreign}");
    }
    assert!(
        parse_relay_token(&token_body()).is_some(),
        "built-in relay accepted"
    );
}

/// 升级前已存的句柄指向白名单外的中转：发送时再判一次，直接 `Dropped`，不发请求。
#[tokio::test]
async fn stored_handle_for_a_foreign_relay_is_dropped_on_send() {
    use std::time::Duration;

    use crate::mobile::relay::fake_relay::bind;

    let (listener, base) = bind().await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for foreign in [FOREIGN_RELAY, base.as_str()] {
        let outcome =
            send_via_relay(&client, &route_to(foreign), &notice(), &[DEFAULT_RELAY_URL]).await;
        assert_eq!(
            outcome,
            SendOutcome::Dropped(RELAY_NOT_ALLOWED.to_owned()),
            "{foreign}"
        );
    }
    let contacted = tokio::time::timeout(Duration::from_millis(200), listener.accept()).await;
    assert!(contacted.is_err(), "no request reaches a foreign relay");
}

/// 推送发往句柄自己的 `relay_url`（手机报 token 时所在的中转），前提是它在白名单里：
/// 这里注入只含 mock 地址的白名单，生产里白名单只有 `DEFAULT_RELAY_URL`。
/// 顺带：收件类发给没声明 `inbox` 的设备降级为 other，合并标识照带（D9）。
#[tokio::test]
async fn relay_push_goes_to_the_handles_own_relay_url() {
    use crate::mobile::relay::constants::PATH_PUSH_SEND;
    use crate::mobile::relay::fake_relay::{accept_http, bind};

    let (listener, base) = bind().await;
    assert_ne!(base, DEFAULT_RELAY_URL);
    let relay = tokio::spawn(async move {
        let request = accept_http(&listener).await;
        let line = request.line.clone();
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
        request
            .respond(200, &[], r#"{"status":"sent","dry_run":false}"#)
            .await;
        (line, body)
    });
    let route = route_to(&base);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let inbox = Notice {
        kind: PushKind::TodoNew,
        group: Some("todo-new".into()),
        ..notice()
    };
    let outcome = send_via_relay(&client, &route, &inbox, &[base.as_str()]).await;
    assert_eq!(outcome, SendOutcome::Sent);
    let (line, body) = relay.await.unwrap();
    assert_eq!(line, format!("POST {PATH_PUSH_SEND} HTTP/1.1"));
    assert_eq!(body[FIELD_PUSH_ID], PUSH_ID);
    assert_eq!(body["kind"], PushKind::Other.as_str());
    assert!(body["collapse"].is_string());
}

#[test]
fn removing_a_device_clears_relay_push_state() {
    let (mut file, _) = paired();
    let (handle, _) = parse_relay_token(&token_body()).unwrap();
    file.relay_push.insert(DEVICE.into(), handle);
    file.push_gone.insert(DEVICE.into());
    file.remove(DEVICE).unwrap();
    assert!(file.relay_push.is_empty());
    assert!(file.push_gone.is_empty());
}
