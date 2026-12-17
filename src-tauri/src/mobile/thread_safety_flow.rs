//! 四个上行安全档帧的宿主处理（docs/mode/手机安全档契约.md §7.5～§7.7、§3.6.1）。
//!
//! 全部在宿主里做完、直接回执，不经前端。会话读循环只做同步部分；公钥确认（最长 60 s）
//! `spawn` 出去，最终回执经 `SERVICE.push` 发出，心跳与出站队列不被卡住。
use super::devices::CompanionFile;
use super::link::Link;
use super::protocol::{types, Frame};
use super::service::{companion_path, now_ms, CloseReason, SERVICE};
use super::thread_safety::{
    code, is_b64url, is_host_frame, lock, signed_global_message, signed_message,
    valid_conversation_id, Level, NonceScope, NONCES, REASON_UNRESTRICTED,
};
use super::thread_safety_audit::{self as audit, proof, result, AuditRow};
use super::thread_safety_gate as gate;
use super::thread_safety_query::state_body;
use crate::thread_safety::{
    self as host, plugin_guard,
    write::{write, MobileOrigin, WriteError, WriteOp, WriteRequest},
    Initiator, Reason, Source,
};

/// 本连接的身份：设备、连接序号、binding、本机证书指纹（会话开始时算好一次）。
#[derive(Debug, Clone)]
pub(super) struct Origin {
    pub device_id: String,
    pub conn_id: u64,
    pub binding: String,
    /// §5.5 的 `desktop_id`：本机证书指纹 `f`（`identity.rs::fingerprint_of`）。局域网下与 binding
    /// 同值，中转时不同，所以分开放。
    pub desktop_id: String,
}

impl Origin {
    /// 会话开始时建一次。binding 与 auth MAC 同一个串（契约 §5.3）：局域网是桌面证书指纹，
    /// 中转取 Noise 通道的 binding；全局签名的 desktop_id 恒为证书指纹 f（§5.5）。
    pub fn new(device_id: &str, conn_id: u64, link: &Link, fingerprint: &str) -> Self {
        Self {
            device_id: device_id.to_owned(),
            conn_id,
            binding: link.binding(fingerprint),
            desktop_id: fingerprint.to_owned(),
        }
    }
}

/// 一条会话持有的安全档身份；会话结束丢弃时，这个连接签出的 nonce 作废
/// （重连后用旧 nonce 一律 challenge_expired）。`Origin` 本身可 clone，守卫只此一份。
pub(super) struct SessionOrigin(pub Origin);

impl Drop for SessionOrigin {
    fn drop(&mut self) {
        super::thread_safety::forget_conn(self.0.conn_id);
    }
}

/// 会话开始：分配连接序号并建好安全档身份。
pub(super) fn session(device_id: &str, link: &Link, fingerprint: &str) -> (u64, SessionOrigin) {
    let conn_id = SERVICE.next_conn_id();
    let origin = Origin::new(device_id, conn_id, link, fingerprint);
    (conn_id, SessionOrigin(origin))
}

/// 会话读循环先问这里：安全档四帧在宿主里处理并回执（§7.5～§7.7）；手机放宽期间点亮
/// unrestricted 插件的 `plugin.toggle` 在转前端前拦下（§7.8.2）。`Some(keep)` = 已处理
/// （`false` 表示要断开），`None` = 照常分发。
pub(super) async fn intercept(origin: &Origin, ws: &mut Link, frame: &Frame) -> Option<bool> {
    let outcome = if is_host_frame(&frame.kind) {
        if frame.id.is_empty() {
            refuse(frame, code::BAD_REQUEST, "frame id is required")
        } else {
            handle(origin, frame).await
        }
    } else if frame.kind == types::PLUGIN_TOGGLE && !frame.id.is_empty() {
        Outcome::Reply(super::thread_safety_query::intercept_plugin_toggle(frame).await?)
    } else {
        return None;
    };
    Some(match outcome {
        Outcome::Reply(reply) => ws.send(reply).await,
        // 等公钥确认：回执由后台任务送达，读循环继续收心跳
        Outcome::Pending => true,
    })
}

pub(super) enum Outcome {
    Reply(Frame),
    /// 回执由后台任务送达，或会话已按吊销关闭。
    Pending,
}

/// 账本里与本功能相关的一台设备。
#[derive(Debug, Clone)]
pub(super) struct Ledger {
    pub name: String,
    pub model: String,
    pub allowed: bool,
    pub key: Option<String>,
}

pub(super) fn read_ledger(file: &CompanionFile, device: &str) -> Option<Ledger> {
    let entry = file.device(device)?;
    Some(Ledger {
        name: entry.name.clone(),
        model: entry.model.clone(),
        allowed: file.safety_allowed(device),
        key: file.safety_key(device).map(|k| k.public_key.clone()),
    })
}

/// 在 `ledger_lock` 下重读账本。
pub(super) async fn load_ledger(device: &str) -> Option<Ledger> {
    let _guard = SERVICE.ledger_lock.lock().await;
    read_ledger(&CompanionFile::load(&companion_path()), device)
}

pub(super) fn refuse(frame: &Frame, code: &str, message: &str) -> Outcome {
    tracing::info!(target: "mobile_safety", kind = %frame.kind, frame_id = %frame.id, code, "refused");
    Outcome::Reply(Frame::ack_err(&frame.id, code, message))
}

pub(super) fn forbidden(frame_id: &str) -> Frame {
    Frame::ack_err_with(
        frame_id,
        code::FORBIDDEN,
        "an unrestricted plugin is active",
        &serde_json::json!({ "reason": REASON_UNRESTRICTED }),
    )
}

/// 设备已被删除：不回 ack，按吊销关会话（手机收到 `session.revoked`）。
pub(super) fn revoked(device: &str) -> Outcome {
    SERVICE.close_session(device, CloseReason::Revoked);
    Outcome::Pending
}

pub(super) fn exists(conv: &str) -> Result<bool, &'static str> {
    host::thread_exists(&crate::host::app_state().user_root(), conv).map_err(|error| {
        tracing::warn!(target: "mobile_safety", %error, "thread lookup failed");
        code::INTERNAL
    })
}

/// 第 1 层插件检查（§7.8.2）：A(t) ∩ U 非空即 `forbidden`。
pub(super) async fn plugin_check(conv: &str) -> Result<(), &'static str> {
    let state = crate::host::app_state();
    gate::plugin_verdict(conv, plugin_guard::blocking_plugins(state, conv).await)
}

pub(super) async fn handle(origin: &Origin, frame: &Frame) -> Outcome {
    match frame.kind.as_str() {
        types::THREAD_SAFETY_CHALLENGE => {
            super::thread_safety_challenge::challenge(origin, frame).await
        }
        types::THREAD_SAFETY_GET => super::thread_safety_query::get(origin, frame).await,
        types::THREAD_SAFETY_GLOBAL_SET => set(origin, frame, true).await,
        _ => set(origin, frame, false).await,
    }
}

// ── set / global_set（§7.5、§3.6.1） ───────────────────────

fn reject(row: AuditRow, frame: &Frame, code: &str) -> Outcome {
    let kind = if code == code::INTERNAL {
        result::FAILED
    } else {
        result::REJECTED
    };
    let row = row.fail(kind, code);
    audit::record_app(&row);
    tracing::info!(target: "mobile_safety", audit_id = %row.audit_id, device_id = %row.device_id,
        conversation_id = ?row.conversation_id, to_level = ?row.to_level, result = row.result, error_code = code, "set");
    match code {
        audit::DEVICE_REVOKED => revoked(&row.device_id),
        code::FORBIDDEN => Outcome::Reply(forbidden(&frame.id)),
        _ => Outcome::Reply(Frame::ack_err(
            &frame.id,
            code,
            "thread safety change refused",
        )),
    }
}

/// 账本复核：设备在、开关开（② / ③ / ⑦）。
async fn recheck(device: &str) -> Result<Ledger, &'static str> {
    let ledger = load_ledger(device).await;
    gate::ledger_gate(ledger.as_ref())?;
    ledger.ok_or(audit::DEVICE_REVOKED)
}

async fn set(origin: &Origin, frame: &Frame, global: bool) -> Outcome {
    let device = origin.device_id.as_str();
    let level = frame.str_field("level").and_then(Level::parse);
    let conv = if global {
        // 全局帧不带 conversation_id；带了按格式错误处理。
        frame
            .body
            .get("conversation_id")
            .is_none()
            .then(String::new)
    } else {
        frame
            .str_field("conversation_id")
            .filter(|c| valid_conversation_id(c))
            .map(str::to_owned)
    };
    let (Some(conv), Some(level)) = (conv, level) else {
        return refuse(
            frame,
            code::BAD_REQUEST,
            "conversation_id or level is invalid",
        );
    };
    let relax = level == Level::AutoAllow;
    let nonce = frame.str_field("nonce").unwrap_or_default();
    let signature = frame.str_field("signature").unwrap_or_default();
    if relax && !(is_b64url(nonce) && is_b64url(signature)) {
        return refuse(frame, code::BAD_REQUEST, "nonce and signature are required");
    }
    let ledger = load_ledger(device).await;
    let name = ledger.as_ref().map(|l| l.name.clone()).unwrap_or_default();
    let proof_kind = if relax { proof::SIGNATURE } else { proof::NONE };
    let mut row = AuditRow::new(device, &name, proof_kind, now_ms());
    row.conversation_id = (!global).then(|| conv.clone());
    row.to_level = Some(level.as_str().to_owned());
    let state = crate::host::app_state();
    row.from_level = Some(if global {
        host::with_cache(state, |c| c.global()).as_str().to_owned()
    } else {
        host::view(state, &conv).level.as_str().to_owned()
    });
    if let Err(code) = gate::ledger_gate(ledger.as_ref()) {
        return reject(row, frame, code);
    }
    let key = ledger.and_then(|l| l.key);
    if !global {
        match exists(&conv) {
            Ok(true) => {}
            Ok(false) => return reject(row, frame, code::NOT_FOUND),
            Err(code) => return reject(row, frame, code),
        }
    }
    if relax {
        let scope = NonceScope {
            device_id: device.to_owned(),
            global,
            conversation_id: conv.clone(),
            level,
            conn_id: origin.conn_id,
        };
        let message = if global {
            signed_global_message(device, &origin.desktop_id, level, nonce, &origin.binding)
        } else {
            signed_message(device, &conv, level, nonce, &origin.binding)
        };
        let proof = gate::Proof {
            nonce,
            signature,
            message: &message,
        };
        let verdict =
            gate::relax_gate(&mut lock(&NONCES), key.as_deref(), &scope, &proof, now_ms());
        if let Err(code) = verdict {
            return reject(row, frame, code);
        }
        if !global {
            if let Err(code) = plugin_check(&conv).await {
                return reject(row, frame, code);
            }
        }
    }
    // ⑦ 再确认一次设备仍在、开关仍开。
    if let Err(code) = recheck(device).await {
        return reject(row, frame, code);
    }
    let mobile = MobileOrigin {
        device_id: device.to_owned(),
        device_name: name,
    };
    let written = if global {
        host::global::set_global(state, level, Initiator::Mobile, Some(mobile)).await
    } else {
        write(
            state,
            WriteRequest {
                thread_id: conv.clone(),
                op: WriteOp::Set(level),
                initiator: Initiator::Mobile,
                reason: Reason::Set,
                mobile: Some(mobile),
            },
        )
        .await
    };
    let view = match written {
        Ok(view) => view,
        Err(error) => {
            let detail = match &error {
                WriteError::Storage(e) | WriteError::Global(e) => e.clone(),
            };
            tracing::warn!(target: "mobile_safety", %detail, global, "write failed");
            return reject(row, frame, code::INTERNAL);
        }
    };
    row.expires_at = (view.source == Source::Mobile)
        .then_some(view.expires_at)
        .flatten();
    audit::record_app(&row);
    tracing::info!(target: "mobile_safety", audit_id = %row.audit_id, device_id = device,
        conversation_id = ?row.conversation_id, to_level = level.as_str(), revision = view.revision, "set ok");
    Outcome::Reply(Frame::ack_ok(&frame.id, state_body(&view)))
}
