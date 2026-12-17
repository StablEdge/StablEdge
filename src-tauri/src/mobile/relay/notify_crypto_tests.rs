use super::*;
use crate::mobile::relay::test_vectors::{encode_hex, hex, section, text};

const OVERSIZED_CONVERSATION_CHARS: usize = 800;

fn vector_notice(b: &serde_json::Value) -> (Notice, String, i64) {
    let plain: serde_json::Value = serde_json::from_str(&text(b, "plaintext_utf8")).unwrap();
    let notice = Notice {
        kind: serde_json::from_value(plain["k"].clone()).unwrap(),
        title: plain["t"].as_str().unwrap().to_owned(),
        body: plain["b"].as_str().unwrap().to_owned(),
        conversation_id: plain["c"].as_str().map(str::to_owned),
        need_id: plain["n"].as_str().map(str::to_owned),
        item_id: plain["x"].as_str().map(str::to_owned),
        group: None,
        app_id: None,
    };
    (
        notice,
        plain["id"].as_str().unwrap().to_owned(),
        plain["ts"].as_i64().unwrap(),
    )
}

#[test]
fn key_derivation_matches_both_vectors() {
    for name in ["b_notify_key_derivation", "b_notify"] {
        let v = section(name);
        let secret = decode_key(&text(&v, "device_secret_b64u")).expect("secret");
        let key = notify_key(&secret, &text(&v, "device_id"));
        assert_eq!(encode_hex(&key), text(&v, "notify_key_hex"), "{name}");
    }
}

#[test]
fn plaintext_aad_and_envelope_match_b_notify() {
    let b = section("b_notify");
    let (notice, id, ts) = vector_notice(&b);
    let padded = plaintext(&notice, &id, ts).unwrap();
    let expected = text(&b, "plaintext_utf8");
    assert_eq!(
        padded.len(),
        b["padded_plaintext_len"].as_u64().unwrap() as usize
    );
    assert_eq!(&padded[..expected.len()], expected.as_bytes());
    assert!(padded[expected.len()..]
        .iter()
        .all(|byte| *byte == PLAINTEXT_PAD_BYTE));

    let push_id = text(&b, "push_id");
    let aad = aad(notice.kind, &push_id);
    assert_eq!(encode_hex(aad.as_bytes()), text(&b, "aad_hex"));

    let secret = decode_key(&text(&b, "device_secret_b64u")).unwrap();
    let key = notify_key(&secret, &text(&b, "device_id"));
    let nonce: [u8; NOTIFY_NONCE_LEN] = hex(&b, "nonce_hex").try_into().unwrap();
    let envelope = seal(&key, nonce, &aad, &padded).unwrap();
    assert_eq!(envelope, text(&b, "envelope_b64u"));
}

#[test]
fn need_id_only_rides_approval_and_question() {
    let mut notice = Notice {
        kind: PushKind::Question,
        title: "t".into(),
        body: "b".into(),
        conversation_id: Some("c1".into()),
        need_id: Some("n1".into()),
        item_id: Some("i1".into()),
        group: Some("channel-peer:telegram:dm-secret".into()),
        app_id: None,
    };
    let text_of = |n: &Notice| String::from_utf8(plaintext(n, "id", 1).unwrap()).unwrap();
    assert!(text_of(&notice).contains(r#""n":"n1""#));
    assert!(
        !text_of(&notice).contains("dm-secret"),
        "group never rides the plaintext"
    );
    assert!(!text_of(&notice).contains(r#""x":"#));
    notice.kind = PushKind::TodoNew;
    let todo = text_of(&notice);
    assert!(todo.contains(r#""x":"i1""#) && !todo.contains(r#""n":"#));
    notice.kind = PushKind::ChannelInbound;
    assert!(!text_of(&notice).contains(r#""x":"#));
    notice.kind = PushKind::Done;
    assert!(!text_of(&notice).contains(r#""n":"#));
    notice.conversation_id = None;
    let plain = text_of(&notice);
    assert!(!plain.contains(r#""c":"#) && !plain.contains(r#""th":"#));
    assert!(!plain.contains("app_id"));
    assert_eq!(plain.len(), PLAINTEXT_PAD_BLOCK);
    // Me 带 app_id（§14.7）；字段类型与 v / k 不变。
    notice.app_id = Some("com.stabledge.me".into());
    let tagged: serde_json::Value =
        serde_json::from_str(text_of(&notice).trim_end()).expect("json");
    assert_eq!(tagged["app_id"], "com.stabledge.me");
    assert_eq!(tagged["v"], 1);
}

#[test]
fn oversized_plaintext_cuts_body_before_title() {
    let notice = Notice {
        kind: PushKind::Approval,
        title: "题".repeat(TITLE_MAX_CHARS * 2),
        body: "字".repeat(BODY_MAX_CHARS * 2),
        // c 与 th 各一份：约 1600 + 标题 180 + 摘要 360 字节，超限但删摘要就够。
        conversation_id: Some("c".repeat(OVERSIZED_CONVERSATION_CHARS)),
        need_id: None,
        item_id: None,
        group: None,
        app_id: None,
    };
    let padded = plaintext(&notice, "id", 1).unwrap();
    assert!(padded.len() <= NOTIFY_PLAINTEXT_MAX);
    let parsed: serde_json::Value =
        serde_json::from_slice(padded.trim_ascii_end()).expect("still json");
    let title = parsed["t"].as_str().unwrap().chars().count();
    let body = parsed["b"].as_str().unwrap().chars().count();
    assert_eq!(title, TITLE_MAX_CHARS, "title untouched while body shrinks");
    assert!(body < BODY_MAX_CHARS);

    let hopeless = Notice {
        conversation_id: Some("c".repeat(NOTIFY_PLAINTEXT_MAX)),
        ..notice
    };
    assert_eq!(plaintext(&hopeless, "id", 1), Err(CryptoError::TooLarge));
}

#[test]
fn encrypt_notice_rejects_bad_secret_and_emits_versioned_envelope() {
    let notice = Notice {
        kind: PushKind::Test,
        title: "t".into(),
        body: "b".into(),
        conversation_id: None,
        need_id: None,
        item_id: None,
        group: None,
        app_id: None,
    };
    assert_eq!(
        encrypt_notice("dev", "short", "p_x", &notice, 1),
        Err(CryptoError::BadSecret)
    );
    let secret = b64u(&[9u8; 32]);
    let sealed = encrypt_notice("dev", &secret, "p_x", &notice, 1).unwrap();
    let raw =
        base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, sealed).unwrap();
    assert_eq!(raw[0], ENVELOPE_VERSION);
    assert_eq!(raw.len(), 1 + NOTIFY_NONCE_LEN + PLAINTEXT_PAD_BLOCK + 16);
    assert_eq!(clip("  a \n b  ", 10), "a b");
    assert_eq!(clip("abcdef", 4).chars().count(), 4);
}

#[test]
fn collapse_ids_are_short_stable_and_per_device() {
    let secret = b64u(&[9u8; 32]);
    let id = collapse_id("dev", &secret, "todo-new").expect("collapse");
    assert_eq!(id.len(), COLLAPSE_ID_LEN);
    assert!(id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    assert_eq!(
        collapse_id("dev", &secret, "todo-new").as_deref(),
        Some(id.as_str())
    );
    assert_ne!(
        collapse_id("dev2", &secret, "todo-new").as_deref(),
        Some(id.as_str())
    );
    assert_ne!(
        collapse_id("dev", &secret, "channel:t1").as_deref(),
        Some(id.as_str())
    );
    assert_eq!(collapse_id("dev", "short", "todo-new"), None);
}
