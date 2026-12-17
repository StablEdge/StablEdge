//! 批量安装的注册表事务与预览辅助（纯 DB，不碰文件系统，便于单测）。

use super::bundle_constants::{INSTALLED_SOURCE, NEW_BUNDLE_MEMBERS_ENABLED};
use crate::commands::skills::db::{list_skills, open_skill_conn};
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::skill_bundle::{
    all_members, assign_member, insert_bundle, SkillBundleMemberRecord, SkillBundleRecord,
};
use rusqlite::{params, OptionalExtension, Transaction};
use std::collections::HashMap;
use std::path::Path;

/// 预览用：已装 Skill 名 → 所属合集 id（不属于合集为 `None`）。读失败返回空表（提示性信息）。
pub(super) fn installed_index(user_root: &Path) -> HashMap<String, Option<String>> {
    let Ok(rows) = list_skills(user_root) else {
        return HashMap::new();
    };
    let members: HashMap<String, String> = open_skill_conn(user_root)
        .ok()
        .and_then(|conn| all_members(&conn).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|member| (member.skill_uuid, member.bundle_id))
        .collect();
    rows.into_iter()
        .map(|row| {
            let bundle = members.get(&row.uuid).cloned();
            (row.name, bundle)
        })
        .collect()
}

/// 要新建的合集（`bundle_id` 由调用方生成，便于日志与测试）。
pub(super) struct BundlePlan {
    pub bundle_id: String,
    pub name: String,
    pub kind: String,
    pub source_type: String,
    pub source_ref: String,
}

/// 一个事务内：全部成员写回来源；有合集时建合集、改归成员（#3）、成员全部启用（#5）。
pub(super) fn commit_batch_registry(
    user_root: &Path,
    names: &[String],
    bundle: Option<&BundlePlan>,
    now_millis: i64,
) -> Result<(), String> {
    let conn = open_skill_conn(user_root)?;
    immediate_with_retry_as(
        &conn,
        |tx| write_batch(tx, names, bundle, now_millis),
        |error| format!("batch registry transaction: {error}"),
    )
}

fn write_batch(
    tx: &Transaction<'_>,
    names: &[String],
    bundle: Option<&BundlePlan>,
    now: i64,
) -> Result<(), String> {
    let sql = |e: rusqlite::Error| format!("batch registry sql: {e}");
    for name in names {
        let changed = tx
            .execute(
                "UPDATE skill_registry SET source = ?2, is_builtin = 0 WHERE name = ?1",
                params![name, INSTALLED_SOURCE],
            )
            .map_err(sql)?;
        if changed == 0 {
            return Err(format!("Skill '{name}' not found after batch sync"));
        }
    }
    let Some(plan) = bundle else {
        return Ok(());
    };
    insert_bundle(
        tx,
        &SkillBundleRecord {
            bundle_id: plan.bundle_id.clone(),
            name: plan.name.clone(),
            kind: plan.kind.clone(),
            source_type: plan.source_type.clone(),
            source_ref: plan.source_ref.clone(),
            installed_at: now,
            updated_at: now,
        },
    )
    .map_err(sql)?;
    for name in names {
        let uuid: Option<String> = tx
            .query_row(
                "SELECT uuid FROM skill_registry WHERE name = ?1",
                [name],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        let uuid = uuid
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| format!("Skill '{name}' has no uuid after batch sync"))?;
        assign_member(
            tx,
            &SkillBundleMemberRecord {
                bundle_id: plan.bundle_id.clone(),
                skill_uuid: uuid,
                skill_name: name.clone(),
            },
        )
        .map_err(sql)?;
        tx.execute(
            "UPDATE skill_registry SET enabled = ?2 WHERE name = ?1",
            params![name, NEW_BUNDLE_MEMBERS_ENABLED as i64],
        )
        .map_err(sql)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "batch_tx_tests.rs"]
mod tests;
