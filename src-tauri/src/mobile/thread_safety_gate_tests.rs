//! 越权拒绝路径：safety_disabled / 设备已删 / key_required / challenge_expired / bad_signature /
//! forbidden，各自独立触发，并确认 nonce 一经出示即作废。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};

use super::*;
use crate::mobile::thread_safety::{signed_message, Level};

const DEV: &str = "dev_GATEGATEGATEGATE";
const CONV: &str = "thread-GATE0001";
const BINDING: &str = "REREREREREREREREREREREREREREREREREREREREREQ";
const NOW: i64 = 1_800_000_000_000;

fn phone() -> (EcdsaKeyPair, String) {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng).unwrap();
    let key =
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng).unwrap();
    let public = URL_SAFE_NO_PAD.encode(key.public_key().as_ref());
    (key, public)
}

fn sign(key: &EcdsaKeyPair, message: &str) -> String {
    let sig = key.sign(&SystemRandom::new(), message.as_bytes()).unwrap();
    URL_SAFE_NO_PAD.encode(sig.as_ref())
}

fn scope(conn: u64) -> NonceScope {
    NonceScope {
        device_id: DEV.into(),
        global: false,
        conversation_id: CONV.into(),
        level: Level::AutoAllow,
        conn_id: conn,
    }
}

fn ledger(allowed: bool) -> Ledger {
    Ledger {
        name: "iPhone".into(),
        model: "iPhone16,1".into(),
        allowed,
        key: None,
    }
}

/// 签发一个 nonce 并按它签好名；返回 (nonce, 待签消息, 签名)。
fn signed(nonces: &mut Nonces, key: &EcdsaKeyPair) -> (String, String, String) {
    let (nonce, _) = nonces.issue(scope(1), NOW);
    let message = signed_message(DEV, CONV, Level::AutoAllow, &nonce, BINDING);
    let signature = sign(key, &message);
    (nonce, message, signature)
}

fn run(
    nonces: &mut Nonces,
    key: Option<&str>,
    scope: &NonceScope,
    parts: &(String, String, String),
) -> Result<(), &'static str> {
    let proof = Proof {
        nonce: &parts.0,
        message: &parts.1,
        signature: &parts.2,
    };
    relax_gate(nonces, key, scope, &proof, NOW + 1)
}

#[test]
fn ledger_gate_refuses_removed_device_and_disabled_switch() {
    assert_eq!(ledger_gate(None), Err(DEVICE_REVOKED));
    assert_eq!(
        ledger_gate(Some(&ledger(false))),
        Err(code::SAFETY_DISABLED)
    );
    assert_eq!(ledger_gate(Some(&ledger(true))), Ok(()));
}

#[test]
fn valid_proof_passes_once() {
    let (key, public) = phone();
    let mut nonces = Nonces::default();
    let parts = signed(&mut nonces, &key);
    assert_eq!(run(&mut nonces, Some(&public), &scope(1), &parts), Ok(()));
    // 同一个 nonce 重放：已作废。
    assert_eq!(
        run(&mut nonces, Some(&public), &scope(1), &parts),
        Err(code::CHALLENGE_EXPIRED)
    );
}

#[test]
fn missing_key_is_key_required_and_leaves_nonce_alone() {
    let (key, public) = phone();
    let mut nonces = Nonces::default();
    let parts = signed(&mut nonces, &key);
    assert_eq!(
        run(&mut nonces, None, &scope(1), &parts),
        Err(code::KEY_REQUIRED)
    );
    // 没登记公钥时不消耗 nonce：登记完成后同一个 nonce 仍可用。
    assert_eq!(run(&mut nonces, Some(&public), &scope(1), &parts), Ok(()));
}

#[test]
fn unknown_expired_or_out_of_scope_nonce_is_challenge_expired() {
    let (key, public) = phone();
    let mut nonces = Nonces::default();
    let forged = {
        let message = signed_message(DEV, CONV, Level::AutoAllow, BINDING, BINDING);
        (BINDING.to_owned(), message.clone(), sign(&key, &message))
    };
    assert_eq!(
        run(&mut nonces, Some(&public), &scope(1), &forged),
        Err(code::CHALLENGE_EXPIRED)
    );

    // 换了连接（会话重连）：nonce 绑定在原连接上。
    let parts = signed(&mut nonces, &key);
    assert_eq!(
        run(&mut nonces, Some(&public), &scope(2), &parts),
        Err(code::CHALLENGE_EXPIRED)
    );

    // 过了 60 秒。
    let parts = signed(&mut nonces, &key);
    let proof = Proof {
        nonce: &parts.0,
        message: &parts.1,
        signature: &parts.2,
    };
    let late = NOW + SAFETY_NONCE_TTL_MS + 1;
    assert_eq!(
        relax_gate(&mut nonces, Some(&public), &scope(1), &proof, late),
        Err(code::CHALLENGE_EXPIRED)
    );
}

#[test]
fn wrong_key_or_tampered_message_is_bad_signature_and_burns_nonce() {
    let (key, public) = phone();
    let (_, other_public) = phone();
    let mut nonces = Nonces::default();

    let parts = signed(&mut nonces, &key);
    assert_eq!(
        run(&mut nonces, Some(&other_public), &scope(1), &parts),
        Err(code::BAD_SIGNATURE)
    );
    // 签名失败后 nonce 已作废，换对的公钥也不能再用。
    assert_eq!(
        run(&mut nonces, Some(&public), &scope(1), &parts),
        Err(code::CHALLENGE_EXPIRED)
    );

    // 签的是另一条对话：宿主按帧里的对话拼消息，验签不过。
    let (nonce, _) = nonces.issue(scope(1), NOW);
    let elsewhere = signed_message(DEV, "thread-OTHER", Level::AutoAllow, &nonce, BINDING);
    let message = signed_message(DEV, CONV, Level::AutoAllow, &nonce, BINDING);
    let tampered = (nonce, message, sign(&key, &elsewhere));
    assert_eq!(
        run(&mut nonces, Some(&public), &scope(1), &tampered),
        Err(code::BAD_SIGNATURE)
    );
}

#[test]
fn unrestricted_plugin_is_forbidden_and_query_failure_is_internal() {
    let ok: Result<Vec<String>, String> = Ok(Vec::new());
    assert_eq!(plugin_verdict(CONV, ok), Ok(()));
    let hit: Result<Vec<String>, String> = Ok(vec!["com.example.pc".into()]);
    assert_eq!(plugin_verdict(CONV, hit), Err(code::FORBIDDEN));
    let failed: Result<Vec<String>, String> = Err("disk".into());
    assert_eq!(plugin_verdict(CONV, failed), Err(code::INTERNAL));
}

const SAFETY_NONCE_TTL_MS: i64 = crate::mobile::thread_safety::SAFETY_NONCE_TTL.as_millis() as i64;
