//! 设备账本里对话安全档的两项（docs/mode/手机安全档契约.md §4.1、§4.4、§9.3）。
//!
//! 以 `#[serde(flatten)]` 并进 `companion.json` 顶层，字段名仍是 `safety_allowed` / `safety_keys`；
//! 旧账本没有这两个字段时按空处理，空表不写出。
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::devices::{CompanionFile, LedgerError};

/// 公钥由本机用户确认后写入时的来源（契约 §4.1 另有随配对写入的 `pair`）。
pub const KEY_SOURCE_CONFIRM: &str = "confirm";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SafetyLedger {
    /// device_id → 是否允许调整对话安全档。缺省即不允许；关闭时删键，不写 `false`。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub safety_allowed: BTreeMap<String, bool>,
    /// device_id → 手机 Secure Enclave 审批公钥。公钥不是机密，放账本里即可。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub safety_keys: BTreeMap<String, SafetyKey>,
}

/// 一台手机登记的审批公钥。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SafetyKey {
    /// P-256 SEC1 非压缩点，base64url 无填充（87 字符）。
    pub public_key: String,
    /// SHA-256 前 8 字节，大写十六进制 4 字符一组。
    pub fingerprint: String,
    /// Unix 秒。
    pub registered_at: i64,
    /// `pair`（随配对登记）或 [`KEY_SOURCE_CONFIRM`]。
    pub source: String,
}

impl SafetyLedger {
    /// 删除设备时一并清掉（§4.4）。
    pub fn forget(&mut self, device_id: &str) {
        self.safety_allowed.remove(device_id);
        self.safety_keys.remove(device_id);
    }
}

impl CompanionFile {
    pub fn safety_allowed(&self, device_id: &str) -> bool {
        self.safety.safety_allowed.get(device_id) == Some(&true)
    }

    pub fn safety_key(&self, device_id: &str) -> Option<&SafetyKey> {
        self.safety.safety_keys.get(device_id)
    }

    /// 开关「允许此手机调整安全档」。关掉时一并忘掉公钥，再开要重新登记。
    pub fn set_safety_allowed(
        &mut self,
        device_id: &str,
        allowed: bool,
    ) -> Result<(), LedgerError> {
        if self.device(device_id).is_none() {
            return Err(LedgerError::Unknown);
        }
        if allowed {
            self.safety
                .safety_allowed
                .insert(device_id.to_owned(), true);
        } else {
            self.safety.forget(device_id);
        }
        Ok(())
    }

    /// 「清除审批密钥」：之后手机要重新登记（§4.4）。
    pub fn clear_safety_key(&mut self, device_id: &str) -> Result<(), LedgerError> {
        if self.device(device_id).is_none() {
            return Err(LedgerError::Unknown);
        }
        self.safety.safety_keys.remove(device_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::devices::MobileDevice;

    fn device(id: &str) -> MobileDevice {
        MobileDevice {
            device_id: id.into(),
            name: format!("phone {id}"),
            model: "iPhone16,1".into(),
            os: "iOS 18".into(),
            paired_at: 1,
            last_seen_at: 1,
        }
    }

    fn key() -> SafetyKey {
        SafetyKey {
            public_key: "BPaLHeD1zmhhkvS9D9NBY4Y_LonThfi8-4WXlTOlesmwTwIqtrCWyL9CgE2OZ9OLP4iGaYDMkD9o_enS4UPZMmc".into(),
            fingerprint: "D12F B2A6 953F 71CA".into(),
            registered_at: 1_793_404_800,
            source: KEY_SOURCE_CONFIRM.into(),
        }
    }

    #[test]
    fn removing_the_device_drops_its_safety_entries() {
        let mut file = CompanionFile::default();
        file.add(device("a")).unwrap();
        file.set_safety_allowed("a", true).unwrap();
        file.safety.safety_keys.insert("a".into(), key());
        file.remove("a").unwrap();
        assert_eq!(file.safety, SafetyLedger::default());
    }

    #[test]
    fn safety_switch_forgets_the_key_when_turned_off() {
        let mut file = CompanionFile::default();
        file.add(device("a")).unwrap();
        assert_eq!(
            file.set_safety_allowed("b", true),
            Err(LedgerError::Unknown)
        );
        file.set_safety_allowed("a", true).unwrap();
        assert!(file.safety_allowed("a"));
        file.safety.safety_keys.insert("a".into(), key());
        assert_eq!(file.clear_safety_key("b"), Err(LedgerError::Unknown));
        file.clear_safety_key("a").unwrap();
        assert!(file.safety_key("a").is_none() && file.safety_allowed("a"));
        file.safety.safety_keys.insert("a".into(), key());
        file.set_safety_allowed("a", false).unwrap();
        assert!(!file.safety_allowed("a"));
        // 关闭时删键，不写 false
        assert_eq!(file.safety, SafetyLedger::default());
    }

    #[test]
    fn old_ledger_without_safety_fields_loads_and_new_fields_round_trip() {
        let old: CompanionFile = serde_json::from_str(r#"{"enabled":true,"devices":[]}"#).unwrap();
        assert_eq!(old.safety, SafetyLedger::default());
        let text = serde_json::to_string(&old).unwrap();
        assert!(!text.contains("safety_"));

        let mut file = CompanionFile::default();
        file.add(device("a")).unwrap();
        file.set_safety_allowed("a", true).unwrap();
        file.safety.safety_keys.insert("a".into(), key());
        let value = serde_json::to_value(&file).unwrap();
        assert_eq!(value["safety_allowed"]["a"], true);
        assert_eq!(value["safety_keys"]["a"]["source"], KEY_SOURCE_CONFIRM);
        assert_eq!(value["safety_keys"]["a"]["registered_at"], 1_793_404_800);
        let back: CompanionFile = serde_json::from_value(value).unwrap();
        assert_eq!(back, file);
    }
}
