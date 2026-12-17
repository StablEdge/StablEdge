//! 手机安全档宿主段单测（docs/mode/手机安全档契约.md §13 中宿主可独立验证的部分）。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};

use super::*;
use crate::mobile::protocol::Frame;

// §5.4 测试向量
pub(super) const V_KEY: &str =
    "BPaLHeD1zmhhkvS9D9NBY4Y_LonThfi8-4WXlTOlesmwTwIqtrCWyL9CgE2OZ9OLP4iGaYDMkD9o_enS4UPZMmc";
pub(super) const V_FP: &str = "D12F B2A6 953F 71CA";
pub(super) const V_DEV: &str = "dev_TESTTESTTESTTEST";
pub(super) const V_CONV: &str = "thread-TEST0001";
pub(super) const V_NONCE: &str = "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU";
pub(super) const V_BINDING: &str = "REREREREREREREREREREREREREREREREREREREREREQ";
pub(super) const V_SIG: &str = "MEUCIQCfLieaOuwoJiEVu236Mja9Z9YyTGDfk5dNbgLEYzy_uAIgRvtFl4Sbyc6wAA5Jq1yxCuzTxjyk3U-DcPDN4_xWYhE";

fn phone_key() -> EcdsaKeyPair {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng).unwrap();
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng).unwrap()
}

fn public_b64(key: &EcdsaKeyPair) -> String {
    URL_SAFE_NO_PAD.encode(key.public_key().as_ref())
}

fn sign(key: &EcdsaKeyPair, message: &str) -> String {
    let sig = key.sign(&SystemRandom::new(), message.as_bytes()).unwrap();
    URL_SAFE_NO_PAD.encode(sig.as_ref())
}

pub(super) fn scope(conv: &str, conn: u64) -> NonceScope {
    NonceScope {
        device_id: V_DEV.into(),
        global: false,
        conversation_id: conv.into(),
        level: Level::AutoAllow,
        conn_id: conn,
    }
}

#[test]
fn test_vector_verifies_and_any_changed_byte_fails() {
    let message = signed_message(V_DEV, V_CONV, Level::AutoAllow, V_NONCE, V_BINDING);
    assert_eq!(message.len(), 162);
    let digest = sha2::Sha256::digest(message.as_bytes());
    assert_eq!(
        digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>(),
        "34900c33ac217faf437d8dd7ec9db4cc298f0b240958a75fecf3a8e1017567e8"
    );
    assert!(valid_public_key(V_KEY));
    assert_eq!(key_fingerprint(V_KEY), V_FP);
    assert!(verify_signature(V_KEY, &message, V_SIG));
    let variants = [
        signed_message(
            V_DEV,
            "thread-TEST0002",
            Level::AutoAllow,
            V_NONCE,
            V_BINDING,
        ),
        signed_message(V_DEV, V_CONV, Level::Confirm, V_NONCE, V_BINDING),
        signed_message(V_DEV, V_CONV, Level::AutoAllow, "VVVV", V_BINDING),
        signed_message(V_DEV, V_CONV, Level::AutoAllow, V_NONCE, "noise:MzMz"),
        signed_message("dev_OTHER", V_CONV, Level::AutoAllow, V_NONCE, V_BINDING),
        format!("{message}\n"),
    ];
    for variant in variants {
        assert!(!verify_signature(V_KEY, &variant, V_SIG), "{variant:?}");
    }
    // 逐字节翻转
    for at in 0..message.len() {
        let mut bytes = message.clone().into_bytes();
        bytes[at] ^= 0x01;
        let changed = String::from_utf8_lossy(&bytes).into_owned();
        assert!(!verify_signature(V_KEY, &changed, V_SIG), "byte {at}");
    }
    // 不是合法 DER
    assert!(!verify_signature(V_KEY, &message, "AAAA"));
}

#[test]
fn self_generated_key_round_trips() {
    let key = phone_key();
    let public = public_b64(&key);
    let message = signed_message("dev_1", "t1", Level::AutoAllow, "N", "FP");
    assert!(verify_signature(&public, &message, &sign(&key, &message)));
    assert!(!verify_signature(V_KEY, &message, &sign(&key, &message)));
}

#[test]
fn fingerprint_is_upper_hex_in_groups_of_four() {
    let fp = key_fingerprint(&public_b64(&phone_key()));
    assert_eq!(fp.len(), 19);
    assert!(fp.split(' ').all(|g| g.len() == 4
        && g.chars()
            .all(|c| c.is_ascii_digit() || c.is_ascii_uppercase())));
}

#[test]
fn field_validation() {
    assert!(valid_conversation_id("thread-1"));
    assert!(!valid_conversation_id(""));
    assert!(!valid_conversation_id("__draft__"));
    assert!(!valid_conversation_id("a\nb"));
    assert!(valid_conversation_id(&"x".repeat(128)));
    assert!(!valid_conversation_id(&"x".repeat(129)));
    assert!(!valid_public_key(&format!("{V_KEY}=")));
    assert!(!valid_public_key(&V_KEY[..86]));
    // 压缩点（0x02 开头）不收
    let mut raw = URL_SAFE_NO_PAD.decode(V_KEY).unwrap();
    raw[0] = 0x02;
    assert!(!valid_public_key(&URL_SAFE_NO_PAD.encode(raw)));
    assert!(is_b64url(V_NONCE) && !is_b64url("") && !is_b64url("a=b"));
}

#[test]
fn key_table() {
    assert_eq!(check_key(None, None), Err(code::KEY_REQUIRED));
    assert_eq!(check_key(None, Some("bad")), Err(code::BAD_REQUEST));
    assert_eq!(
        check_key(None, Some(V_KEY)),
        Ok(KeyCheck::Register(V_KEY.into()))
    );
    assert_eq!(
        check_key(Some(V_KEY), None),
        Ok(KeyCheck::Known(V_KEY.into()))
    );
    assert_eq!(
        check_key(Some(V_KEY), Some(V_KEY)),
        Ok(KeyCheck::Known(V_KEY.into()))
    );
    let other = public_b64(&phone_key());
    assert_eq!(
        check_key(Some(V_KEY), Some(&other)),
        Err(code::KEY_MISMATCH)
    );
}

#[test]
fn nonce_is_single_use_and_bound_to_scope() {
    let mut nonces = Nonces::default();
    let (nonce, expires) = nonces.issue(scope("A", 1), 0);
    assert_eq!(nonce.len(), 43);
    assert_eq!(expires, 60_000);
    assert!(nonces.take(&nonce, &scope("A", 1), 1));
    // 重放
    assert!(!nonces.take(&nonce, &scope("A", 1), 2));
    // 换对话：取出即作废，之后正确范围也不行
    let (n2, _) = nonces.issue(scope("A", 1), 0);
    assert!(!nonces.take(&n2, &scope("B", 1), 1));
    assert!(!nonces.take(&n2, &scope("A", 1), 1));
    // 换连接
    let (n3, _) = nonces.issue(scope("A", 1), 0);
    assert!(!nonces.take(&n3, &scope("A", 2), 1));
    // 过期（61 s）
    let (n4, _) = nonces.issue(scope("A", 1), 0);
    assert!(!nonces.take(&n4, &scope("A", 1), 61_000));
}

#[test]
fn at_most_four_nonces_per_device_oldest_evicted() {
    let mut nonces = Nonces::default();
    let issued: Vec<String> = (0..5).map(|i| nonces.issue(scope("A", 1), i).0).collect();
    assert_eq!(nonces.len_for(V_DEV), MAX_PENDING_NONCES_PER_DEVICE);
    assert!(!nonces.take(&issued[0], &scope("A", 1), 10));
    assert!(nonces.take(&issued[4], &scope("A", 1), 10));
}

#[test]
fn nonces_cleared_by_conn_and_device() {
    let mut nonces = Nonces::default();
    let (a, _) = nonces.issue(scope("A", 1), 0);
    let (b, _) = nonces.issue(scope("A", 2), 0);
    nonces.forget_conn(1);
    assert!(!nonces.take(&a, &scope("A", 1), 1));
    let (c, _) = nonces.issue(scope("A", 2), 0);
    nonces.forget_device(V_DEV);
    assert!(!nonces.take(&b, &scope("A", 2), 1));
    assert!(!nonces.take(&c, &scope("A", 2), 1));
}

#[test]
fn key_gate_one_pending_per_device_and_cooldown() {
    let mut gate = KeyGate::default();
    let (id, mut rx) = gate.begin("d1", 0).unwrap();
    assert_eq!(
        gate.begin("d1", 0).unwrap_err(),
        "a key confirmation is already pending"
    );
    assert!(gate.begin("d2", 0).is_ok());
    assert!(gate.decide(&id, false));
    assert_eq!(rx.try_recv(), Ok(false));
    assert!(!gate.decide(&id, true));
    gate.reject("d1", 0);
    let cooldown = SAFETY_KEY_REJECT_COOLDOWN.as_millis() as i64;
    assert!(gate.begin("d1", cooldown - 1).is_err());
    assert!(gate.begin("d1", cooldown).is_ok());
}

#[test]
fn key_gate_drop_device_cancels_waiting_prompt() {
    let mut gate = KeyGate::default();
    let (_, mut rx) = gate.begin("d1", 0).unwrap();
    gate.drop_device("d1");
    // 发送端被丢弃：等待方按拒绝收场
    assert!(rx.try_recv().is_err());
    assert!(gate.begin("d1", 0).is_ok());
}

#[test]
fn ack_err_with_cannot_override_reserved_fields() {
    let frame = Frame::ack_err_with(
        "f",
        "forbidden",
        "m",
        &serde_json::json!({ "reason": "r", "ok": true, "code": "x", "re": "y" }),
    );
    assert_eq!(frame.body["ok"], false);
    assert_eq!(frame.body["code"], "forbidden");
    assert_eq!(frame.body["re"], "f");
    assert_eq!(frame.body["reason"], "r");
}

#[test]
fn constants_match_contract() {
    assert_eq!(SAFETY_NONCE_BYTES, 32);
    assert_eq!(SAFETY_NONCE_TTL.as_secs(), 60);
    assert_eq!(SAFETY_KEY_CONFIRM_TIMEOUT.as_secs(), 60);
    assert_eq!(SAFETY_KEY_REJECT_COOLDOWN.as_secs(), 300);
    assert_eq!(MAX_PENDING_NONCES_PER_DEVICE, 4);
    assert_eq!(SAFETY_SIGNATURE_PREFIX, "stabledge.thread_safety.v1");
    assert_eq!(
        SAFETY_GLOBAL_SIGNATURE_PREFIX,
        "stabledge.thread_safety.global.v1"
    );
    assert_eq!(SAFETY_GLOBAL_SCOPE, "global");
    assert_eq!(SAFETY_AUDIT_MAX_ROWS, 2000);
}

#[path = "thread_safety_tests_global.rs"]
mod global;
#[path = "thread_safety_keys_tests.rs"]
mod keys;
