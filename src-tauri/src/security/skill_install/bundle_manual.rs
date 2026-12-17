//! 手动合集服务（Q403）：把已装 Skill 新建 / 并入合集、改名、移出成员、解散手动合集。
//!
//! 这些操作只改分组（见 [`super::bundle_manual_store`]），不 reload sidecar、不动 Skill 目录；
//! 完成后广播 `skills_registry_changed(reason=bundle_updated)`，页面沿用现有刷新。
//! 任何已登记的 Skill 都能并入（只做归类）。「连成员一起卸载」不在这里：直接复用
//! [`SkillInstallService::uninstall_bundle`] 与命令层的企业发布检查，只卸载用户自己装的成员。
//! Agent 侧不开放这些操作（没有网关路由）。

use super::bundle_constants::{MAX_BATCH_CANDIDATES, MAX_BUNDLE_NAME_CHARS, REASON_BUNDLE_UPDATED};
use super::bundle_manual_store::{
    add_bundle_members, create_manual_bundle, dissolve_manual_bundle, remove_bundle_members,
    rename_manual_bundle,
};
use super::carrier::now_millis;
use super::*;
use std::collections::HashSet;

/// 合集名去首尾空白后非空且不超长。
pub(super) fn validate_bundle_name(name: &str) -> Result<String, SkillInstallError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_BUNDLE_NAME_CHARS {
        return Err(SkillInstallError::BundleRequestInvalid);
    }
    Ok(trimmed.to_string())
}

/// 成员 uuid 非空、不重复、数量在上限内。
pub(super) fn validate_member_uuids(uuids: &[String]) -> Result<(), SkillInstallError> {
    if uuids.is_empty() || uuids.len() > MAX_BATCH_CANDIDATES {
        return Err(SkillInstallError::BundleRequestInvalid);
    }
    let mut seen = HashSet::new();
    if uuids
        .iter()
        .any(|uuid| uuid.trim().is_empty() || !seen.insert(uuid.as_str()))
    {
        return Err(SkillInstallError::BundleRequestInvalid);
    }
    Ok(())
}

impl SkillInstallService {
    async fn with_bundle_write<T>(
        &self,
        op: impl FnOnce(&AccountBinding) -> Result<T, SkillInstallError>,
        synced_count: impl FnOnce(&T) -> u32,
    ) -> Result<T, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        let _commit_guard = self.commit_lock.lock().await;
        let value = op(&account)?;
        (self.emit_registry_changed)(SkillsRegistryChangedPayload {
            reason: REASON_BUNDLE_UPDATED.to_string(),
            synced_count: synced_count(&value),
        });
        Ok(value)
    }

    pub async fn create_manual_bundle(
        &self,
        name: &str,
        skill_uuids: &[String],
    ) -> Result<SkillBundleSummary, SkillInstallError> {
        let name = validate_bundle_name(name)?;
        validate_member_uuids(skill_uuids)?;
        let bundle_id = uuid::Uuid::new_v4().to_string();
        self.with_bundle_write(
            |account| {
                create_manual_bundle(
                    &account.user_root,
                    &bundle_id,
                    &name,
                    skill_uuids,
                    now_millis(),
                )
                .map_err(Into::into)
            },
            |summary| summary.member_count,
        )
        .await
    }

    pub async fn add_bundle_members(
        &self,
        bundle_id: &str,
        skill_uuids: &[String],
    ) -> Result<SkillBundleSummary, SkillInstallError> {
        validate_member_uuids(skill_uuids)?;
        self.with_bundle_write(
            |account| {
                add_bundle_members(&account.user_root, bundle_id, skill_uuids, now_millis())
                    .map_err(Into::into)
            },
            |summary| summary.member_count,
        )
        .await
    }

    pub async fn rename_bundle(
        &self,
        bundle_id: &str,
        name: &str,
    ) -> Result<SkillBundleSummary, SkillInstallError> {
        let name = validate_bundle_name(name)?;
        self.with_bundle_write(
            |account| {
                rename_manual_bundle(&account.user_root, bundle_id, &name, now_millis())
                    .map_err(Into::into)
            },
            |summary| summary.member_count,
        )
        .await
    }

    /// 移出成员；合集因此变空时被删除，返回 `None`。
    pub async fn remove_bundle_members(
        &self,
        bundle_id: &str,
        skill_uuids: &[String],
    ) -> Result<Option<SkillBundleSummary>, SkillInstallError> {
        validate_member_uuids(skill_uuids)?;
        self.with_bundle_write(
            |account| {
                remove_bundle_members(&account.user_root, bundle_id, skill_uuids)
                    .map_err(Into::into)
            },
            |summary| summary.as_ref().map_or(0, |value| value.member_count),
        )
        .await
    }

    /// 解散手动合集，成员 Skill 全部保留；返回原成员数。
    pub async fn dissolve_bundle(&self, bundle_id: &str) -> Result<u32, SkillInstallError> {
        self.with_bundle_write(
            |account| dissolve_manual_bundle(&account.user_root, bundle_id).map_err(Into::into),
            |count| *count,
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn bundle_name_is_trimmed_and_bounded() {
        assert_eq!(validate_bundle_name("  办公套件 ").unwrap(), "办公套件");
        assert!(matches!(
            validate_bundle_name("   "),
            Err(SkillInstallError::BundleRequestInvalid)
        ));
        let long = "名".repeat(MAX_BUNDLE_NAME_CHARS + 1);
        assert!(validate_bundle_name(&long).is_err());
        assert!(validate_bundle_name(&"名".repeat(MAX_BUNDLE_NAME_CHARS)).is_ok());
    }

    #[test]
    fn member_uuids_reject_empty_blank_duplicate_and_oversized() {
        assert!(validate_member_uuids(&ids(&["a", "b"])).is_ok());
        assert!(validate_member_uuids(&[]).is_err());
        assert!(validate_member_uuids(&ids(&["a", " "])).is_err());
        assert!(validate_member_uuids(&ids(&["a", "a"])).is_err());
        let many: Vec<String> = (0..=MAX_BATCH_CANDIDATES).map(|i| i.to_string()).collect();
        assert!(validate_member_uuids(&many).is_err());
    }
}
