//! 中转相关机密在 vault 里的读写：Noise 静态私钥、会合凭据（rv_id / rv_secret / 注册时的中转地址）。
//!
//! 与设备账本共用 `ledger_lock` 串行化读改写。
// TODO(2026-10-31): relay-service.md §4.1 R15 要求二者是本机级；暂随账号存，迁移方案见报告。
use super::relay::noise::{random_key, Key32};
use super::relay::register::{validate, Registration};
use super::relay::sign::{b64u, decode_key};
use super::service::{vault, SERVICE};
use super::vault::{RelaySecrets, SecretBundle, SecretVault};

/// 读 Noise 静态私钥（没有就生成并写回）与已存的会合凭据（含注册时的中转地址）。
pub(super) async fn load() -> Result<(Key32, Option<RelaySecrets>), String> {
    let _guard = SERVICE.ledger_lock.lock().await;
    let vault = vault();
    let mut bundle = vault.load()?;
    let (noise_priv, created) = ensure_noise_key(&mut bundle);
    if created {
        vault.store(&bundle)?;
    }
    let saved = bundle.relay.filter(|relay| validate(&relay.registration));
    Ok((noise_priv, saved))
}

fn ensure_noise_key(bundle: &mut SecretBundle) -> (Key32, bool) {
    if let Some(key) = decode_key(&bundle.noise_static_priv) {
        return (key, false);
    }
    let key = random_key();
    bundle.noise_static_priv = b64u(&key);
    (key, true)
}

/// 新注册的凭据落 vault；调用方可能在同步回调里，所以另起任务。
pub(super) fn persist(url: String, registration: Registration) {
    crate::runtime::spawn_background(async move {
        let _guard = SERVICE.ledger_lock.lock().await;
        let vault = vault();
        let stored = vault.load().and_then(|mut bundle| {
            bundle.relay = Some(RelaySecrets { url, registration });
            vault.store(&bundle)
        });
        if let Err(error) = stored {
            tracing::warn!(%error, "mobile relay: could not save registration");
        }
    });
}

/// 删本地 rv 凭据。`only` 给出时只删这个 rv_id：新注册的已经写进去了就不动。
pub(super) async fn forget(only: Option<&str>) {
    let _guard = SERVICE.ledger_lock.lock().await;
    let vault = vault();
    let cleared = vault.load().and_then(|mut bundle| {
        if !clear(&mut bundle, only) {
            return Ok(());
        }
        vault.store(&bundle)
    });
    if let Err(error) = cleared {
        tracing::warn!(%error, "mobile relay: could not clear retired registration");
    }
}

fn clear(bundle: &mut SecretBundle, only: Option<&str>) -> bool {
    let stored = bundle.relay.as_ref().map(|r| r.registration.rv_id.as_str());
    if stored.is_none() || (only.is_some() && stored != only) {
        return false;
    }
    bundle.relay = None;
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_rv(rv_id: &str) -> SecretBundle {
        SecretBundle {
            relay: Some(RelaySecrets {
                url: "https://relay.example.com".into(),
                registration: Registration {
                    rv_id: rv_id.into(),
                    rv_secret: b64u(&[9u8; 32]),
                    kv: 1,
                },
            }),
            ..SecretBundle::default()
        }
    }

    #[test]
    fn noise_key_is_generated_once() {
        let mut bundle = SecretBundle::default();
        let (key, created) = ensure_noise_key(&mut bundle);
        assert!(created);
        assert_eq!(ensure_noise_key(&mut bundle), (key, false));
    }

    #[test]
    fn forgetting_a_retired_rv_keeps_a_newer_registration() {
        let mut bundle = with_rv("r_new");
        assert!(!clear(&mut bundle, Some("r_old")));
        assert!(bundle.relay.is_some());
        assert!(clear(&mut bundle, Some("r_new")));
        assert!(bundle.relay.is_none());
        let mut bundle = with_rv("r_any");
        assert!(clear(&mut bundle, None));
        assert!(!clear(&mut bundle, None));
    }

    #[test]
    fn relay_secrets_round_trip_flattened() {
        let bundle = with_rv("r_x");
        let raw = serde_json::to_string(&bundle).unwrap();
        assert!(raw.contains(r#""rv_id":"r_x""#));
        let back: SecretBundle = serde_json::from_str(&raw).unwrap();
        assert_eq!(back, bundle);
        // 老 bundle 没有中转字段也能读。
        let legacy: SecretBundle = serde_json::from_str(r#"{"cert_der":"a"}"#).unwrap();
        assert!(legacy.relay.is_none() && legacy.noise_static_priv.is_empty());
    }
}
