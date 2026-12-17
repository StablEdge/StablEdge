//! `thread.safety.challenge`：校验、公钥登记分流、插件检查与签发 nonce（docs/mode/手机安全档契约.md §7.6）。
use super::protocol::Frame;
use super::service::now_ms;
use super::thread_safety::{
    self as ts, code, lock, valid_conversation_id, valid_public_key, KeyCheck, Level, NonceScope,
    KEY_GATE, NONCES,
};
use super::thread_safety_flow::{
    exists, forbidden, load_ledger, plugin_check, refuse, revoked, Origin, Outcome,
};
use super::thread_safety_keys::{register_key, KeyRequest};

// ── 目标：对话或全局 ─────────────────────────────────────

/// challenge 的作用域。`None` = 全局。
fn challenge_target(frame: &Frame) -> Result<Option<String>, ()> {
    let conv = frame.body.get("conversation_id");
    match frame.str_field("scope").unwrap_or("thread") {
        ts::SAFETY_GLOBAL_SCOPE if conv.is_none() => Ok(None),
        "thread" => match frame.str_field("conversation_id") {
            Some(c) if valid_conversation_id(c) => Ok(Some(c.to_owned())),
            _ => Err(()),
        },
        _ => Err(()),
    }
}

// ── challenge（§7.6） ─────────────────────────────────────

pub(super) async fn challenge(origin: &Origin, frame: &Frame) -> Outcome {
    let presented = frame.str_field("public_key").map(str::to_owned);
    let level = frame.str_field("level").and_then(Level::parse);
    let (Ok(conv), Some(Level::AutoAllow)) = (challenge_target(frame), level) else {
        return refuse(
            frame,
            code::BAD_REQUEST,
            "scope, conversation_id or level is invalid",
        );
    };
    if presented.as_deref().is_some_and(|k| !valid_public_key(k)) {
        return refuse(frame, code::BAD_REQUEST, "public_key is malformed");
    }
    let Some(ledger) = load_ledger(&origin.device_id).await else {
        return revoked(&origin.device_id);
    };
    if !ledger.allowed {
        return refuse(
            frame,
            code::SAFETY_DISABLED,
            "safety adjustment is off for this phone",
        );
    }
    if let Some(conv) = &conv {
        match exists(conv) {
            Ok(true) => {}
            Ok(false) => return refuse(frame, code::NOT_FOUND, "conversation not found"),
            Err(code) => return refuse(frame, code, "could not read conversations"),
        }
    }
    match ts::check_key(ledger.key.as_deref(), presented.as_deref()) {
        Ok(KeyCheck::Known(_)) => issue(origin, frame, conv.as_deref()).await,
        Ok(KeyCheck::Register(key)) => {
            let (request_id, decision) = match lock(&KEY_GATE).begin(&origin.device_id, now_ms()) {
                Ok(started) => started,
                Err(message) => return refuse(frame, code::KEY_REJECTED, message),
            };
            let request = KeyRequest {
                request_id,
                ledger,
                key,
                conv,
            };
            crate::runtime::spawn_background(register_key(
                origin.clone(),
                frame.clone(),
                request,
                decision,
            ));
            Outcome::Pending
        }
        Err(code) => refuse(frame, code, "public key problem"),
    }
}

/// ⑤ 插件检查（只对对话）+ ⑥ 签发 nonce。
pub(super) async fn issue(origin: &Origin, frame: &Frame, conv: Option<&str>) -> Outcome {
    if let Some(conv) = conv {
        match plugin_check(conv).await {
            Ok(()) => {}
            Err(code::FORBIDDEN) => return Outcome::Reply(forbidden(&frame.id)),
            Err(code) => return refuse(frame, code, "could not read plugin grants"),
        }
    }
    let scope = NonceScope {
        device_id: origin.device_id.clone(),
        global: conv.is_none(),
        conversation_id: conv.unwrap_or_default().to_owned(),
        level: Level::AutoAllow,
        conn_id: origin.conn_id,
    };
    let (nonce, expires_at) = lock(&NONCES).issue(scope, now_ms());
    // binding 只供诊断：手机必须用自己算出的值签名（§5.3）。
    Outcome::Reply(Frame::ack_ok(
        &frame.id,
        serde_json::json!({ "nonce": nonce, "expires_at": expires_at, "binding": origin.binding }),
    ))
}
