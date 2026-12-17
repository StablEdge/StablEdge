//! 已配对旧设备在 challenge 里首次带公钥：桌面确认后登记（docs/mode/手机安全档契约.md §4.3）。
use tokio::sync::oneshot;

use super::devices::CompanionFile;
use super::devices_safety::{SafetyKey, KEY_SOURCE_CONFIRM};
use super::events::{MobileSafetyKeyRequestPayload, MobileSafetyKeyResolvedPayload};
use super::protocol::Frame;
use super::service::{companion_path, now_ms, now_secs, CloseReason, SERVICE};
use super::thread_safety::{code, key_fingerprint, lock, KEY_GATE, SAFETY_KEY_CONFIRM_TIMEOUT};
use super::thread_safety_audit::{self as audit, proof, result, AuditRow};
use super::thread_safety_challenge::issue;
use super::thread_safety_flow::{Ledger, Origin, Outcome};

use crate::ipc::constants::thread_events;

pub(super) struct KeyRequest {
    pub request_id: String,
    pub ledger: Ledger,
    pub key: String,
    /// `None` = 全局 challenge。
    pub conv: Option<String>,
}

/// 等确认、写入、签发 nonce；在后台任务里跑，结果经 `SERVICE.push` 送达。
pub(super) async fn register_key(
    origin: Origin,
    frame: Frame,
    request: KeyRequest,
    decision: oneshot::Receiver<bool>,
) {
    let device = origin.device_id.as_str();
    let fingerprint = key_fingerprint(&request.key);
    let _ = crate::host::emit(
        thread_events::MOBILE_SAFETY_KEY_REQUEST,
        MobileSafetyKeyRequestPayload {
            request_id: request.request_id.clone(),
            device_id: device.to_owned(),
            device_name: request.ledger.name.clone(),
            model: request.ledger.model.clone(),
            fingerprint: fingerprint.clone(),
            expires_at: now_ms() + SAFETY_KEY_CONFIRM_TIMEOUT.as_millis() as i64,
        },
    );
    let decided = match tokio::time::timeout(SAFETY_KEY_CONFIRM_TIMEOUT, decision).await {
        Ok(Ok(true)) => Ok(()),
        Ok(_) => Err("rejected"),
        Err(_) => Err("timeout"),
    };
    lock(&KEY_GATE).finish(&request.request_id);
    // 允许之后在锁内复核：设备在、开关开、仍未登记（§4.3 末条）。
    let saved = match decided {
        Ok(()) => save_key(device, &request.key, &fingerprint).await,
        Err(_) => Err(code::KEY_REJECTED),
    };
    let outcome = match (&saved, decided) {
        (Ok(()), _) => "accepted",
        (Err(_), Err("timeout")) => "timeout",
        _ => "rejected",
    };
    let _ = crate::host::emit(
        thread_events::MOBILE_SAFETY_KEY_RESOLVED,
        MobileSafetyKeyResolvedPayload {
            request_id: request.request_id,
            outcome: outcome.into(),
        },
    );
    if decided == Err("rejected") {
        lock(&KEY_GATE).reject(device, now_ms());
    }
    let mut row = AuditRow::new(device, &request.ledger.name, proof::KEY_REGISTER, now_ms());
    row.conversation_id = request.conv.clone();
    if let Err(code) = saved {
        row = row.fail(result::REJECTED, code);
    }
    audit::record_app(&row);
    tracing::info!(target: "mobile_safety", audit_id = %row.audit_id, device_id = device, %fingerprint, outcome, "key registration");
    let reply = match saved {
        Ok(()) => match issue(&origin, &frame, request.conv.as_deref()).await {
            Outcome::Reply(reply) => reply,
            Outcome::Pending => return,
        },
        Err(audit::DEVICE_REVOKED) => {
            SERVICE.close_session(device, CloseReason::Revoked);
            return;
        }
        Err(code) => Frame::ack_err(&frame.id, code, "the computer did not confirm the key"),
    };
    SERVICE.push(Some(device), &reply);
}

/// 写入前复核；纯逻辑，便于单测。
pub(super) fn save_key_into(
    file: &mut CompanionFile,
    device: &str,
    key: &str,
    fingerprint: &str,
    now_secs: i64,
) -> Result<(), &'static str> {
    if file.device(device).is_none() {
        return Err(audit::DEVICE_REVOKED);
    }
    if !file.safety_allowed(device) || file.safety_key(device).is_some() {
        return Err(code::KEY_REJECTED);
    }
    file.safety.safety_keys.insert(
        device.to_owned(),
        SafetyKey {
            public_key: key.to_owned(),
            fingerprint: fingerprint.to_owned(),
            registered_at: now_secs,
            source: KEY_SOURCE_CONFIRM.into(),
        },
    );
    Ok(())
}

async fn save_key(device: &str, key: &str, fingerprint: &str) -> Result<(), &'static str> {
    let path = companion_path();
    let _guard = SERVICE.ledger_lock.lock().await;
    let mut file = CompanionFile::load(&path);
    save_key_into(&mut file, device, key, fingerprint, now_secs())?;
    file.save(&path).map_err(|error| {
        tracing::warn!(target: "mobile_safety", %error, "could not save public key");
        code::INTERNAL
    })
}
