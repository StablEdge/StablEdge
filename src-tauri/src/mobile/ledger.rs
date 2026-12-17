//! 配对成功时写设备账本：账本条目、手机 Noise 静态公钥、设备密钥一次写齐。
//!
//! 公钥（中转握手或局域网 `pair.hello.noise_static` 报来的）只是公开信息，记在账本里；
//! 中转 `d:` 会话据此认人（[`super::origin::Origin::admits`]）。密钥只进钥匙串。
use super::devices::{CompanionFile, MobileDevice, PhoneKey};
use super::service::{companion_path, vault, SERVICE};
use super::vault::{SecretBundle, SecretVault};

/// 账本满时的内部原因串，`server.rs` 据此回 `pair.rejected{reason:"full"}`。
pub(super) const LEDGER_FULL: &str = "full";

/// 设备账本里加一台，密钥写进钥匙串。满了返回 `Err(LEDGER_FULL)`。
pub(super) async fn add_device(
    device: MobileDevice,
    secret: &str,
    phone_key: Option<PhoneKey>,
) -> Result<(), String> {
    let _guard = SERVICE.ledger_lock.lock().await;
    let path = companion_path();
    let mut file = CompanionFile::load(&path);
    let vault = vault();
    let mut bundle = vault.load()?;
    record(&mut file, &mut bundle, device, secret, phone_key)?;
    vault.store(&bundle)?;
    file.save(&path).map_err(|error| error.to_string())
}

fn record(
    file: &mut CompanionFile,
    bundle: &mut SecretBundle,
    device: MobileDevice,
    secret: &str,
    phone_key: Option<PhoneKey>,
) -> Result<(), String> {
    let device_id = device.device_id.clone();
    file.add(device).map_err(|_| LEDGER_FULL.to_owned())?;
    if let Some(key) = phone_key {
        file.phone_keys.insert(device_id.clone(), key);
    }
    bundle.devices.insert(device_id, secret.to_owned());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::devices::PhoneKeySource;

    fn device(id: &str) -> MobileDevice {
        MobileDevice {
            device_id: id.into(),
            name: "iPhone".into(),
            model: "iPhone16,1".into(),
            os: "iOS 18".into(),
            paired_at: 1,
            last_seen_at: 1,
        }
    }

    #[test]
    fn record_writes_ledger_secret_and_phone_key_together() {
        let (mut file, mut bundle) = (CompanionFile::default(), SecretBundle::default());
        let key = PhoneKey {
            phone_static_pub: "pub".into(),
            source: PhoneKeySource::Relay,
        };
        record(
            &mut file,
            &mut bundle,
            device("dev_a"),
            "s",
            Some(key.clone()),
        )
        .unwrap();
        record(&mut file, &mut bundle, device("dev_b"), "t", None).unwrap();
        assert!(file.device("dev_a").is_some());
        assert_eq!(file.phone_keys.get("dev_a"), Some(&key));
        // 局域网老手机没报公钥：只能直连，中转 d: 会话会被 origin 拒掉。
        assert!(!file.phone_keys.contains_key("dev_b"));
        assert_eq!(bundle.devices.get("dev_b").map(String::as_str), Some("t"));
    }
}
