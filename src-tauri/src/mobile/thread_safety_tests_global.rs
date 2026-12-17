//! §5.5 全局签名向量、对话与全局 nonce 互不通用、安全档帧不进业务白名单。
use sha2::Digest;

use super::super::*;
use super::{scope, V_BINDING, V_CONV, V_DEV, V_KEY, V_NONCE, V_SIG};
use crate::mobile::protocol::{types, BUSINESS_TYPES};

const V_DESKTOP: &str = "ZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmY";
const V_GSIG: &str = "MEUCIQCfLieaOuwoJiEVu236Mja9Z9YyTGDfk5dNbgLEYzy_uAIgQCTTf7Azjwfl5e8lPLyXEUJNaPOMNyfLU3UHD9B8dcU";

fn global_scope(conn: u64) -> NonceScope {
    NonceScope {
        global: true,
        ..scope("", conn)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn global_vector_verifies_and_cannot_be_swapped() {
    let message = signed_global_message(V_DEV, V_DESKTOP, Level::AutoAllow, V_NONCE, V_BINDING);
    assert_eq!(message.len(), 204);
    assert_eq!(
        hex(&sha2::Sha256::digest(message.as_bytes())),
        "c9bf9a3e249f0ad7c45ebb853473b7589e247389ee6e71f054dfc0b47f49e711"
    );
    assert!(verify_signature(V_KEY, &message, V_GSIG));
    // 交叉：对话签名验全局原文、全局签名验对话原文都失败
    let thread = signed_message(V_DEV, V_CONV, Level::AutoAllow, V_NONCE, V_BINDING);
    assert!(!verify_signature(V_KEY, &message, V_SIG));
    assert!(!verify_signature(V_KEY, &thread, V_GSIG));
    // 换 desktop_id、desktop_id 与 binding 拼反、换设备、末尾多换行
    let variants = [
        signed_global_message(V_DEV, V_BINDING, Level::AutoAllow, V_NONCE, V_BINDING),
        signed_global_message(V_DEV, V_BINDING, Level::AutoAllow, V_NONCE, V_DESKTOP),
        signed_global_message("dev_OTHER", V_DESKTOP, Level::AutoAllow, V_NONCE, V_BINDING),
        format!("{message}\n"),
    ];
    for variant in variants {
        assert!(!verify_signature(V_KEY, &variant, V_GSIG), "{variant:?}");
    }
}

#[test]
fn thread_and_global_nonces_do_not_mix() {
    let mut nonces = Nonces::default();
    let (thread_nonce, _) = nonces.issue(scope(V_CONV, 1), 0);
    assert!(!nonces.take(&thread_nonce, &global_scope(1), 1));
    let (global_nonce, _) = nonces.issue(global_scope(1), 0);
    assert!(!nonces.take(&global_nonce, &scope(V_CONV, 1), 1));
    let (global_nonce, _) = nonces.issue(global_scope(1), 0);
    assert!(nonces.take(&global_nonce, &global_scope(1), 1));
}

#[test]
fn host_frames_are_not_business_frames() {
    for kind in [
        types::THREAD_SAFETY_CHALLENGE,
        types::THREAD_SAFETY_SET,
        types::THREAD_SAFETY_GET,
        types::THREAD_SAFETY_GLOBAL_SET,
    ] {
        assert!(is_host_frame(kind), "{kind}");
        assert!(!BUSINESS_TYPES.contains(&kind), "{kind}");
    }
    assert!(!is_host_frame(types::THREAD_SAFETY_CHANGED));
    assert!(BUSINESS_TYPES.contains(&types::PLUGIN_TOGGLE));
}
