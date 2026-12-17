//! 手动合集的注册表读写（Q403）。纯 DB：不碰文件系统、不碰 sidecar。
//!
//! 并入只做归类（用户 11-18）：任何已登记的 Skill 都能并入，内置 / 插件 / 企业 / 市场 / 第三方
//! 来源也一样。「能不能删」是另一回事，由整组卸载的 [`super::bundle::plan_bundle_uninstall`] 判定。
//!
//! 手动合集只改分组：`skill_bundle(kind=manual)` 与 `skill_bundle_member`，绝不动
//! `skill_registry` 行、Skill 目录或 carrier 关联。一个 Skill 最多属于一个合集：并入时经
//! [`assign_member`] 离开原合集（原合集变空则一并删除，与安装改归同一规则）。

use super::bundle_constants::MANUAL_BUNDLE_SOURCE_TYPE;
use super::bundle_store::summary_of;
use super::{SkillBundleSummary, SkillInstallError};
use crate::commands::skills::db::open_skill_conn;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::skill_bundle::{
    assign_member, bundle_of_skill, delete_bundle, get_bundle, insert_bundle, remove_member,
    rename_bundle, SkillBundleMemberRecord, SkillBundleRecord, BUNDLE_KIND_MANUAL,
};
use rusqlite::{OptionalExtension, Transaction};
use std::path::Path;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ManualBundleError {
    NotFound,
    NotManual,
    /// 成员在 `skill_registry` 里不存在。
    Ineligible,
    Sql(String),
}

impl From<ManualBundleError> for SkillInstallError {
    fn from(value: ManualBundleError) -> Self {
        match value {
            ManualBundleError::NotFound => Self::BundleNotFound,
            ManualBundleError::NotManual => Self::BundleNotManual,
            ManualBundleError::Ineligible => Self::BundleMemberIneligible,
            ManualBundleError::Sql(detail) => {
                tracing::warn!(code = "SKILL_BUNDLE_MANUAL_SQL_FAILED", "{detail}");
                Self::RegistrySyncFailed
            }
        }
    }
}

type StoreResult<T> = Result<T, ManualBundleError>;

fn sql(error: rusqlite::Error) -> ManualBundleError {
    ManualBundleError::Sql(format!("manual skill bundle sql: {error}"))
}

fn open(user_root: &Path) -> StoreResult<rusqlite::Connection> {
    open_skill_conn(user_root).map_err(ManualBundleError::Sql)
}

/// 取要并入的成员名；任一 uuid 在 registry 里不存在就整批拒绝（不做部分写入）。
fn registered_name(tx: &Transaction<'_>, skill_uuid: &str) -> StoreResult<String> {
    tx.query_row(
        "SELECT name FROM skill_registry WHERE uuid = ?1",
        [skill_uuid],
        |row| row.get(0),
    )
    .optional()
    .map_err(sql)?
    .ok_or(ManualBundleError::Ineligible)
}

fn assign_all(tx: &Transaction<'_>, bundle_id: &str, skill_uuids: &[String]) -> StoreResult<()> {
    for skill_uuid in skill_uuids {
        let skill_name = registered_name(tx, skill_uuid)?;
        assign_member(
            tx,
            &SkillBundleMemberRecord {
                bundle_id: bundle_id.to_string(),
                skill_uuid: skill_uuid.clone(),
                skill_name,
            },
        )
        .map_err(sql)?;
    }
    Ok(())
}

fn summary(conn: &rusqlite::Connection, bundle_id: &str) -> StoreResult<SkillBundleSummary> {
    let record = get_bundle(conn, bundle_id)
        .map_err(sql)?
        .ok_or(ManualBundleError::NotFound)?;
    summary_of(conn, record).map_err(sql)
}

/// 新建手动合集并把成员并入（一个事务）；成员原属的合集变空时一并删除。
pub(super) fn create_manual_bundle(
    user_root: &Path,
    bundle_id: &str,
    name: &str,
    skill_uuids: &[String],
    now_millis: i64,
) -> StoreResult<SkillBundleSummary> {
    let conn = open(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            insert_bundle(
                tx,
                &SkillBundleRecord {
                    bundle_id: bundle_id.to_string(),
                    name: name.to_string(),
                    kind: BUNDLE_KIND_MANUAL.to_string(),
                    source_type: MANUAL_BUNDLE_SOURCE_TYPE.to_string(),
                    source_ref: String::new(),
                    installed_at: now_millis,
                    updated_at: now_millis,
                },
            )
            .map_err(sql)?;
            assign_all(tx, bundle_id, skill_uuids)
        },
        sql,
    )?;
    summary(&conn, bundle_id)
}

/// 把 Skill 并入已有合集（任意 kind）；已在本合集里的保持不变。
pub(super) fn add_bundle_members(
    user_root: &Path,
    bundle_id: &str,
    skill_uuids: &[String],
    now_millis: i64,
) -> StoreResult<SkillBundleSummary> {
    let conn = open(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            if get_bundle(tx, bundle_id).map_err(sql)?.is_none() {
                return Err(ManualBundleError::NotFound);
            }
            assign_all(tx, bundle_id, skill_uuids)?;
            crate::storage::db::skill_bundle::touch_bundle(tx, bundle_id, now_millis)
                .map_err(sql)?;
            Ok(())
        },
        sql,
    )?;
    summary(&conn, bundle_id)
}

pub(super) fn rename_manual_bundle(
    user_root: &Path,
    bundle_id: &str,
    name: &str,
    now_millis: i64,
) -> StoreResult<SkillBundleSummary> {
    let conn = open(user_root)?;
    if !rename_bundle(&conn, bundle_id, name, now_millis).map_err(sql)? {
        return Err(ManualBundleError::NotFound);
    }
    summary(&conn, bundle_id)
}

/// 把成员移出合集（Skill 保留）；不在本合集里的 uuid 跳过。合集变空时删除并返回 `None`。
pub(super) fn remove_bundle_members(
    user_root: &Path,
    bundle_id: &str,
    skill_uuids: &[String],
) -> StoreResult<Option<SkillBundleSummary>> {
    let conn = open(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            if get_bundle(tx, bundle_id).map_err(sql)?.is_none() {
                return Err(ManualBundleError::NotFound);
            }
            for skill_uuid in skill_uuids {
                if bundle_of_skill(tx, skill_uuid).map_err(sql)?.as_deref() == Some(bundle_id) {
                    remove_member(tx, skill_uuid).map_err(sql)?;
                }
            }
            Ok(())
        },
        sql,
    )?;
    match summary(&conn, bundle_id) {
        Ok(value) => Ok(Some(value)),
        Err(ManualBundleError::NotFound) => Ok(None),
        Err(error) => Err(error),
    }
}

/// 解散手动合集：只删合集与成员行（含合集自身的关联），Skill 与其 carrier 关联保留。
/// 安装生成的合集不走这里（它们的「卸载」是连成员一起卸载）。
pub(super) fn dissolve_manual_bundle(user_root: &Path, bundle_id: &str) -> StoreResult<u32> {
    let conn = open(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            let record = get_bundle(tx, bundle_id)
                .map_err(sql)?
                .ok_or(ManualBundleError::NotFound)?;
            if record.kind != BUNDLE_KIND_MANUAL {
                return Err(ManualBundleError::NotManual);
            }
            let members = crate::storage::db::skill_bundle::members_of(tx, bundle_id)
                .map_err(sql)?
                .len();
            delete_bundle(tx, bundle_id).map_err(sql)?;
            Ok(u32::try_from(members).unwrap_or(u32::MAX))
        },
        sql,
    )
}

#[cfg(test)]
#[path = "bundle_manual_store_tests.rs"]
mod tests;
