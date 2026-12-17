//! `thread.safety.set` / `global_set` 的拒绝判定（docs/mode/手机安全档契约.md §7.5 ②～⑥）。
//!
//! 纯函数：账本、nonce 表、签名、插件集合都由调用方读好传进来，[`super::thread_safety_flow`]
//! 负责读取、落审计和回帧；拒绝路径的单测直接驱动这里。

use super::thread_safety::{code, verify_signature, NonceScope, Nonces};
use super::thread_safety_audit::DEVICE_REVOKED;
use super::thread_safety_flow::Ledger;

/// ② / ③：设备还在账本里、「允许此手机调整安全档」开着。
pub(super) fn ledger_gate(ledger: Option<&Ledger>) -> Result<(), &'static str> {
    match ledger {
        None => Err(DEVICE_REVOKED),
        Some(ledger) if !ledger.allowed => Err(code::SAFETY_DISABLED),
        Some(_) => Ok(()),
    }
}

/// 放宽时要出示的证明。
pub(super) struct Proof<'a> {
    pub nonce: &'a str,
    pub signature: &'a str,
    /// 按 §5 拼好的待签消息。
    pub message: &'a str,
}

/// ④ / ⑤ / ⑥：已登记公钥、nonce 有效且范围一致（取出即作废，不论后面是否通过）、签名验过。
pub(super) fn relax_gate(
    nonces: &mut Nonces,
    key: Option<&str>,
    scope: &NonceScope,
    proof: &Proof<'_>,
    now: i64,
) -> Result<(), &'static str> {
    let Some(key) = key else {
        return Err(code::KEY_REQUIRED);
    };
    if !nonces.take(proof.nonce, scope, now) {
        return Err(code::CHALLENGE_EXPIRED);
    }
    if !verify_signature(key, proof.message, proof.signature) {
        return Err(code::BAD_SIGNATURE);
    }
    Ok(())
}

/// 第 1 层插件检查（§7.8.2）：A(t) ∩ U 非空即 `forbidden`，查询失败按 `internal`。
pub(super) fn plugin_verdict<E: std::fmt::Display>(
    conv: &str,
    hit: Result<Vec<String>, E>,
) -> Result<(), &'static str> {
    match hit {
        Ok(hit) if hit.is_empty() => Ok(()),
        Ok(hit) => {
            tracing::info!(target: "mobile_safety", conversation_id = conv, plugins = ?hit, "unrestricted plugin blocks relax");
            Err(code::FORBIDDEN)
        }
        Err(error) => {
            tracing::warn!(target: "mobile_safety", %error, "plugin set query failed");
            Err(code::INTERNAL)
        }
    }
}

#[cfg(test)]
#[path = "thread_safety_gate_tests.rs"]
mod tests;
