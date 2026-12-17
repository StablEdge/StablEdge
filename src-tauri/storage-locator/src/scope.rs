//! 账号身份 → 存储键（tenant 段 + user 段）的求值规则。

use crate::layout::{user_id_to_hash, DEFAULT_TENANT_ID};

/// 求存储键所需的身份字段（来自 `system.db` 的 `active_identity` + `identity_scope_alias_v2`）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IdentityKeys {
    pub scope_tenant_id: String,
    pub scope_user_id: String,
    pub storage_tenant_key: Option<String>,
    pub storage_user_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageKeys {
    pub tenant_key: String,
    pub user_hash: String,
}

/// 有后端身份时优先用 v2 别名里的存储键，缺省回退到 scope 字段（旧 v1 形状）；
/// 未登录后端时使用本地设备账号，tenant 为 `default`。
pub fn storage_keys(identity: Option<&IdentityKeys>, device_user_id: &str) -> StorageKeys {
    match identity {
        Some(value) => StorageKeys {
            tenant_key: value
                .storage_tenant_key
                .clone()
                .unwrap_or_else(|| value.scope_tenant_id.clone()),
            user_hash: value
                .storage_user_key
                .clone()
                .unwrap_or_else(|| user_id_to_hash(&value.scope_user_id)),
        },
        None => StorageKeys {
            tenant_key: DEFAULT_TENANT_ID.to_owned(),
            user_hash: user_id_to_hash(device_user_id),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEVICE: &str = "0123456789abcdef0123";

    #[test]
    fn local_account_uses_default_tenant() {
        let keys = storage_keys(None, DEVICE);
        assert_eq!(keys.tenant_key, "default");
        assert_eq!(keys.user_hash, "0123456789abcdef");
    }

    #[test]
    fn v2_alias_keys_win() {
        let identity = IdentityKeys {
            scope_tenant_id: "t1".into(),
            scope_user_id: "fedcba9876543210ffff".into(),
            storage_tenant_key: Some("tk".into()),
            storage_user_key: Some("uk".into()),
        };
        let keys = storage_keys(Some(&identity), DEVICE);
        assert_eq!(
            (keys.tenant_key.as_str(), keys.user_hash.as_str()),
            ("tk", "uk")
        );
    }

    #[test]
    fn legacy_identity_falls_back_to_scope_fields() {
        let identity = IdentityKeys {
            scope_tenant_id: "t1".into(),
            scope_user_id: "fedcba9876543210ffff".into(),
            ..IdentityKeys::default()
        };
        let keys = storage_keys(Some(&identity), DEVICE);
        assert_eq!(
            (keys.tenant_key.as_str(), keys.user_hash.as_str()),
            ("t1", "fedcba9876543210")
        );
    }
}
