//! 合集的注册表读写（纯 DB，不碰文件系统与 sidecar，便于单测）。

use super::bundle_constants::BUNDLE_TOGGLE_SKIPPED_SOURCES;
use super::{SkillBundleMember, SkillBundleSummary};
use crate::commands::skills::db::open_skill_conn;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::skill_ability_link::{delete_links_for_owner, OWNER_KIND_SKILL};
use crate::storage::db::skill_bundle::{
    delete_bundle, get_bundle, list_bundles, members_of, touch_bundle, SkillBundleRecord,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// 卸载时需要的成员信息：registry 行可能已被 stale cleanup 删掉，此时 `source_path` 与
/// `source` 都为 `None`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct BundleMemberRow {
    pub skill_uuid: String,
    pub skill_name: String,
    pub source_path: Option<String>,
    pub is_builtin: bool,
    pub source: Option<String>,
}

fn source_of(conn: &Connection, skill_uuid: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT source FROM skill_registry WHERE uuid = ?1",
        [skill_uuid],
        |row| row.get(0),
    )
    .optional()
}

fn sql(error: rusqlite::Error) -> String {
    format!("skill bundle sql: {error}")
}

fn enabled_of(conn: &Connection, skill_uuid: &str) -> rusqlite::Result<bool> {
    let value: Option<i64> = conn
        .query_row(
            "SELECT enabled FROM skill_registry WHERE uuid = ?1",
            [skill_uuid],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value.unwrap_or(0) != 0)
}

pub(super) fn summary_of(
    conn: &Connection,
    record: SkillBundleRecord,
) -> rusqlite::Result<SkillBundleSummary> {
    let members = members_of(conn, &record.bundle_id)?;
    let mut enabled_count = 0u32;
    for member in &members {
        if enabled_of(conn, &member.skill_uuid)? {
            enabled_count += 1;
        }
    }
    let member_count = u32::try_from(members.len()).unwrap_or(u32::MAX);
    Ok(SkillBundleSummary {
        bundle_id: record.bundle_id,
        name: record.name,
        kind: record.kind,
        source_type: record.source_type,
        source_ref: record.source_ref,
        installed_at: record.installed_at,
        members: members
            .into_iter()
            .map(|m| SkillBundleMember {
                skill_uuid: m.skill_uuid,
                skill_name: m.skill_name,
            })
            .collect(),
        enabled_count,
        member_count,
    })
}

pub(super) fn list_bundle_summaries(user_root: &Path) -> Result<Vec<SkillBundleSummary>, String> {
    let conn = open_skill_conn(user_root)?;
    let records = list_bundles(&conn).map_err(sql)?;
    records
        .into_iter()
        .map(|record| summary_of(&conn, record).map_err(sql))
        .collect()
}

pub(super) fn bundle_summary(
    user_root: &Path,
    bundle_id: &str,
) -> Result<Option<SkillBundleSummary>, String> {
    let conn = open_skill_conn(user_root)?;
    match get_bundle(&conn, bundle_id).map_err(sql)? {
        Some(record) => summary_of(&conn, record).map(Some).map_err(sql),
        None => Ok(None),
    }
}

/// 一个事务内把合集成员的 `skill_registry.enabled` 写成 `enabled`，并刷新合集 `updated_at`。
/// [`BUNDLE_TOGGLE_SKIPPED_SOURCES`] 来源的成员不动。合集不存在返回 `Ok(None)`；否则返回
/// 写过的成员名（供推送 sidecar）。
pub(super) fn set_members_enabled(
    user_root: &Path,
    bundle_id: &str,
    enabled: bool,
    now_millis: i64,
) -> Result<Option<Vec<String>>, String> {
    let conn = open_skill_conn(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            if !touch_bundle(tx, bundle_id, now_millis).map_err(sql)? {
                return Ok(None);
            }
            let mut names = Vec::new();
            for member in members_of(tx, bundle_id).map_err(sql)? {
                let source = source_of(tx, &member.skill_uuid).map_err(sql)?;
                if source
                    .as_deref()
                    .is_some_and(|value| BUNDLE_TOGGLE_SKIPPED_SOURCES.contains(&value))
                {
                    continue;
                }
                tx.execute(
                    "UPDATE skill_registry SET enabled = ?2 WHERE uuid = ?1",
                    params![member.skill_uuid, enabled as i64],
                )
                .map_err(sql)?;
                names.push(member.skill_name);
            }
            Ok(Some(names))
        },
        sql,
    )
}

/// 合集成员及其 registry 位置；合集不存在返回 `Ok(None)`。
pub(super) fn bundle_member_rows(
    user_root: &Path,
    bundle_id: &str,
) -> Result<Option<Vec<BundleMemberRow>>, String> {
    let conn = open_skill_conn(user_root)?;
    if get_bundle(&conn, bundle_id).map_err(sql)?.is_none() {
        return Ok(None);
    }
    let members = members_of(&conn, bundle_id).map_err(sql)?;
    let mut rows = Vec::with_capacity(members.len());
    for member in members {
        let found: Option<(String, i64, String)> = conn
            .query_row(
                "SELECT source_path, is_builtin, source FROM skill_registry WHERE uuid = ?1",
                [&member.skill_uuid],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(sql)?;
        let (source_path, is_builtin, source) = match found {
            Some((path, builtin, source)) => (Some(path), builtin != 0, Some(source)),
            None => (None, false, None),
        };
        rows.push(BundleMemberRow {
            skill_uuid: member.skill_uuid,
            skill_name: member.skill_name,
            source_path,
            is_builtin,
            source,
        });
    }
    Ok(Some(rows))
}

/// 整组卸载的注册表收尾（一个事务）：删 `removed` 成员的 registry 行与 carrier 关联，再删合集
/// （含全部成员行和合集自身关联）。只移出的成员不在 `removed` 里，它们的 registry 行保留、变回散装。
/// 目录已在调用前移入隔离区并 reload，行可能已被 stale cleanup 删掉，故幂等。
pub(super) fn commit_bundle_uninstall_registry(
    user_root: &Path,
    bundle_id: &str,
    removed: &[BundleMemberRow],
) -> Result<(), String> {
    let conn = open_skill_conn(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| {
            for member in removed {
                tx.execute(
                    "DELETE FROM skill_registry WHERE uuid = ?1",
                    [&member.skill_uuid],
                )
                .map_err(sql)?;
                delete_links_for_owner(tx, OWNER_KIND_SKILL, &member.skill_uuid).map_err(sql)?;
            }
            delete_bundle(tx, bundle_id).map_err(sql)?;
            Ok(())
        },
        sql,
    )
}

#[cfg(test)]
#[path = "bundle_store_tests.rs"]
mod tests;
