//! 直连 APNs 的账本 / 钥匙串部分：发通知、收 token、导入 / 删除 .p8。方案 C 第 2 步起走宿主上下文；
//! 导入 / 删除只有图形版的推送命令调，随命令门控。
use super::super::devices::{CompanionFile, PushToken};
use super::super::protocol::Frame;
use super::super::service::{companion_path, emit_devices_changed, vault, SERVICE};
use super::super::vault::SecretVault;
#[cfg(any(test, feature = "gui"))]
use super::ApnsKey;
#[cfg(feature = "gui")]
use super::JWT_CACHE;
use super::{send_one, MobilePushResult, Outcome};

#[cfg(feature = "gui")]
const P8_MAX_BYTES: u64 = 8 * 1024;

/// 发给有 token 的设备，跳过 `skip` 里的（在线的、改走中转的，见 [`super::super::push_route`]）。
/// 没导入推送密钥时返回 `Err("no_key")`。
pub(in crate::mobile) async fn notify(
    body: &serde_json::Value,
    skip: &[String],
) -> Result<Vec<MobilePushResult>, String> {
    let key = vault().load()?.apns.ok_or("no_key")?;
    let file = CompanionFile::load(&companion_path());
    let mut results = Vec::new();
    let mut dropped = Vec::new();
    for (device_id, token) in &file.push_tokens {
        if skip.contains(device_id) {
            continue;
        }
        let outcome = send_one(&key, token, body).await;
        tracing::info!(device_id = %device_id, env = %token.env, ?outcome, "mobile push sent");
        if let Outcome::DropToken(_) = outcome {
            dropped.push(device_id.clone());
        }
        results.push(MobilePushResult {
            device_id: device_id.clone(),
            ok: outcome == Outcome::Sent,
            reason: match outcome {
                Outcome::Sent => None,
                Outcome::DropToken(reason) | Outcome::Failed(reason) => Some(reason),
            },
        });
    }
    if !dropped.is_empty() {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        file.push_tokens.retain(|id, _| !dropped.contains(id));
        let _ = file.save(&path);
    }
    Ok(results)
}

/// 手机上报 token：只认已配对设备，以最后一次为准。不回执（手机那边是 fire-and-forget）。
pub(in crate::mobile) async fn on_token_frame(device_id: &str, frame: &Frame) -> bool {
    let token = frame.body["token"].as_str().unwrap_or_default();
    let env = frame.body["env"].as_str().unwrap_or_default();
    let Some(token) = PushToken::parse(token, env) else {
        tracing::warn!(device_id, "mobile companion push token rejected");
        return true;
    };
    let changed = {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        if file.device(device_id).is_none() {
            return true;
        }
        let changed = file.push_tokens.get(device_id) != Some(&token);
        if changed {
            file.push_tokens.insert(device_id.to_owned(), token.clone());
            if let Err(error) = file.save(&path) {
                tracing::warn!(%error, "mobile companion push token not saved");
            }
        }
        changed
    };
    tracing::info!(device_id, env = %token.env, changed, "mobile companion push token received");
    if changed {
        emit_devices_changed();
    }
    true
}

/// 读 .p8 文件并校验，写进钥匙串。
#[cfg(feature = "gui")]
pub(in crate::mobile) fn import_key(
    path: &str,
    key_id: &str,
    team_id: &str,
) -> Result<ApnsKey, &'static str> {
    let meta = std::fs::metadata(path).map_err(|_| "file")?;
    if !meta.is_file() || meta.len() > P8_MAX_BYTES {
        return Err("p8");
    }
    let pem = std::fs::read_to_string(path).map_err(|_| "p8")?;
    let key = ApnsKey::from_p8(&pem, key_id, team_id)?;
    let vault = vault();
    let mut bundle = vault.load().map_err(|_| "vault")?;
    bundle.apns = Some(key.clone());
    vault.store(&bundle).map_err(|_| "vault")?;
    *JWT_CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(key)
}

#[cfg(any(test, feature = "gui"))]
impl ApnsKey {
    /// 从 .p8（PEM）导入；Key ID / Team ID 都是 Apple 的 10 位大写字母数字。
    pub fn from_p8(pem: &str, key_id: &str, team_id: &str) -> Result<Self, &'static str> {
        use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
        use base64::Engine;
        use ring::rand::SystemRandom;
        use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};

        let key_id = key_id.trim().to_ascii_uppercase();
        let team_id = team_id.trim().to_ascii_uppercase();
        let apple_id = |id: &str| id.len() == 10 && id.bytes().all(|b| b.is_ascii_alphanumeric());
        if !apple_id(&key_id) {
            return Err("key_id");
        }
        if !apple_id(&team_id) {
            return Err("team_id");
        }
        let body: String = pem
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with("-----"))
            .collect();
        let der = STANDARD.decode(body).map_err(|_| "p8")?;
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &SystemRandom::new())
            .map_err(|_| "p8")?;
        Ok(Self {
            key_id,
            team_id,
            key_der: URL_SAFE_NO_PAD.encode(der),
        })
    }
}

#[cfg(feature = "gui")]
pub(in crate::mobile) fn remove_key() -> Result<(), String> {
    let vault = vault();
    let mut bundle = vault.load()?;
    bundle.apns = None;
    vault.store(&bundle)?;
    *JWT_CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}
