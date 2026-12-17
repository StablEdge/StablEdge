//! 稳定认证主体与物理存储键契约。
//!
//! 本模块只提供确定性计算和只读映射类型；S0 不修改现有账号目录或 alias 表。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;

#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRINCIPAL_HASH_VERSION_V1: u8 = 1;
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRINCIPAL_HASH_VERSION_V2: u8 = 2;
const PRINCIPAL_DOMAIN_SEPARATOR: &str = "stabledge:principal:v2\0";

/// 个人身份（一家企业都没有的账号，Q-305）固定用的 tenant：`identity` 校验要求
/// `PrincipalKind::Personal` 只能配它，账号分区和 broker 换号判断都认它。
pub const PERSONAL_TENANT: &str = "personal";
/// 企业 JWT 里不可用的租户占位值（与前端 `identityAfterCompany` 一致），企业身份不许用它。
pub const DEFAULT_TENANT: &str = "default";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PrincipalKind {
    Enterprise,
    Personal,
    Local,
}

impl PrincipalKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Enterprise => "enterprise",
            Self::Personal => "personal",
            Self::Local => "local",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "enterprise" => Some(Self::Enterprise),
            "personal" => Some(Self::Personal),
            "local" => Some(Self::Local),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StablePrincipal {
    pub auth_issuer: String,
    pub stable_subject_id: String,
    pub principal_key: String,
    pub kind: PrincipalKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "me", allow(dead_code))]
pub struct StorageScopeKey {
    pub auth_tenant_id: String,
    pub principal_key: String,
    pub storage_tenant_key: String,
    pub storage_user_key: String,
    pub hash_version: u8,
}

pub fn stable_principal(
    auth_issuer: &str,
    stable_subject_id: &str,
    kind: PrincipalKind,
) -> Result<StablePrincipal, &'static str> {
    validate_identity_component(auth_issuer, "auth_issuer")?;
    validate_identity_component(stable_subject_id, "stable_subject_id")?;
    let canonical = format!(
        "{PRINCIPAL_DOMAIN_SEPARATOR}{auth_issuer}\0{stable_subject_id}\0{}",
        kind.as_str()
    );
    let digest = format!("{:x}", Sha256::digest(canonical.as_bytes()));
    Ok(StablePrincipal {
        auth_issuer: auth_issuer.to_owned(),
        stable_subject_id: stable_subject_id.to_owned(),
        principal_key: format!("p2_{}", &digest[..32]),
        kind,
    })
}

impl StorageScopeKey {
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn for_new_v2(
        principal: &StablePrincipal,
        auth_tenant_id: &str,
    ) -> Result<Self, &'static str> {
        if auth_tenant_id.trim() != auth_tenant_id || !safe_path_segment(auth_tenant_id) {
            return Err("auth_tenant_id is not a safe storage path segment");
        }
        Ok(Self {
            auth_tenant_id: auth_tenant_id.to_owned(),
            principal_key: principal.principal_key.clone(),
            storage_tenant_key: auth_tenant_id.to_owned(),
            storage_user_key: principal.principal_key.clone(),
            hash_version: PRINCIPAL_HASH_VERSION_V2,
        })
    }

    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn frozen_v1(
        auth_tenant_id: &str,
        principal_key: &str,
        storage_tenant_key: &str,
        storage_user_key: &str,
    ) -> Result<Self, &'static str> {
        if auth_tenant_id.trim() != auth_tenant_id
            || auth_tenant_id.is_empty()
            || !safe_path_segment(storage_tenant_key)
            || !safe_path_segment(storage_user_key)
        {
            return Err("legacy storage key is not a safe path segment");
        }
        Ok(Self {
            auth_tenant_id: auth_tenant_id.to_owned(),
            principal_key: principal_key.to_owned(),
            storage_tenant_key: storage_tenant_key.to_owned(),
            storage_user_key: storage_user_key.to_owned(),
            hash_version: PRINCIPAL_HASH_VERSION_V1,
        })
    }
}

fn validate_identity_component(value: &str, label: &'static str) -> Result<(), &'static str> {
    if value.is_empty()
        || value
            .chars()
            .any(|character| character.is_whitespace() || character == '\0')
    {
        return Err(match label {
            "auth_issuer" => "auth_issuer contains forbidden whitespace or NUL",
            _ => "stable_subject_id contains forbidden whitespace or NUL",
        });
    }
    Ok(())
}

#[cfg_attr(feature = "me", allow(dead_code))]
fn safe_path_segment(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.chars().any(|ch| matches!(ch, '/' | '\\' | '\0'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn principal_key_is_stable_and_issuer_scoped() {
        let first = stable_principal("issuer-a", "subject-1", PrincipalKind::Personal).unwrap();
        let repeated = stable_principal("issuer-a", "subject-1", PrincipalKind::Personal).unwrap();
        let other_issuer =
            stable_principal("issuer-b", "subject-1", PrincipalKind::Personal).unwrap();
        assert_eq!(first.principal_key, repeated.principal_key);
        assert_eq!(first.principal_key, "p2_bbc73827b363c2962b5d7288827bc2d3");
        assert_ne!(first.principal_key, other_issuer.principal_key);
        let enterprise =
            stable_principal("issuer-a", "subject-1", PrincipalKind::Enterprise).unwrap();
        assert_ne!(first.principal_key, enterprise.principal_key);
        assert_eq!(first.principal_key.len(), 35);
    }

    #[test]
    fn v2_scope_separates_tenants_without_changing_principal() {
        let principal = stable_principal("issuer", "subject", PrincipalKind::Enterprise).unwrap();
        let company_a = StorageScopeKey::for_new_v2(&principal, "company-a").unwrap();
        let company_b = StorageScopeKey::for_new_v2(&principal, "company-b").unwrap();
        assert_eq!(company_a.principal_key, company_b.principal_key);
        assert_ne!(company_a.storage_tenant_key, company_b.storage_tenant_key);
        assert_eq!(company_a.storage_user_key, principal.principal_key);
    }

    #[test]
    fn frozen_v1_keeps_existing_physical_keys() {
        let scope = StorageScopeKey::frozen_v1(
            "auth-company",
            "p2_example",
            "legacy-tenant",
            "0123456789abcdef",
        )
        .unwrap();
        assert_eq!(scope.hash_version, PRINCIPAL_HASH_VERSION_V1);
        assert_eq!(scope.storage_tenant_key, "legacy-tenant");
        assert_eq!(scope.storage_user_key, "0123456789abcdef");
    }

    #[test]
    fn storage_keys_reject_path_traversal() {
        let principal = stable_principal("issuer", "subject", PrincipalKind::Local).unwrap();
        assert!(StorageScopeKey::for_new_v2(&principal, "../other").is_err());
        assert!(StorageScopeKey::frozen_v1("tenant", "p2_x", "tenant", "..").is_err());
    }

    #[test]
    fn principal_components_reject_ambiguous_separators_and_whitespace() {
        assert!(stable_principal("a", "b\0c", PrincipalKind::Personal).is_err());
        assert!(stable_principal("a\0b", "c", PrincipalKind::Personal).is_err());
        assert!(stable_principal(" issuer", "subject", PrincipalKind::Personal).is_err());
        assert!(stable_principal("issuer", "subject ", PrincipalKind::Personal).is_err());
        assert!(stable_principal("issuer", "sub ject", PrincipalKind::Personal).is_err());
    }

    #[test]
    fn principal_key_matches_the_frozen_golden_vector() {
        let principal = stable_principal(
            "https://issuer.example",
            "subject-123",
            PrincipalKind::Personal,
        )
        .unwrap();
        assert_eq!(
            principal.principal_key,
            "p2_41999ee52d40540e70fa5b9e4818250b"
        );
    }
}
