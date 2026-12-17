//! 组表读写（只操作 user.db，不碰钥匙串与 `index.json`）。写入函数都要求调用方已开
//! IMMEDIATE 事务；组名比较一律走 [`super::fold`]，组空了由 [`prune_empty`] 删除。

use super::{codes, db_error, fold, SecretEnvGroup, SECRET_ENV_GROUP_MAX};
use crate::security::error::SecurityError;
use rusqlite::{params, Connection, OptionalExtension};

/// 作用域列（与 `credential_registry` 同口径）。
pub(super) struct Owner<'a> {
    pub tenant: &'a str,
    pub principal: &'a str,
}

pub(super) fn list(conn: &Connection, owner: &Owner<'_>) -> rusqlite::Result<Vec<SecretEnvGroup>> {
    let mut groups: Vec<SecretEnvGroup> = conn
        .prepare(
            "SELECT group_id, name, description FROM secret_env_group
             WHERE auth_tenant_id = ?1 AND principal_key = ?2",
        )?
        .query_map(params![owner.tenant, owner.principal], |row| {
            Ok(SecretEnvGroup {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                members: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let members: Vec<(String, String)> = conn
        .prepare(
            "SELECT group_id, var_name FROM secret_env_group_member
             WHERE auth_tenant_id = ?1 AND principal_key = ?2
             ORDER BY position, var_name",
        )?
        .query_map(params![owner.tenant, owner.principal], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (group_id, var_name) in members {
        if let Some(group) = groups.iter_mut().find(|group| group.id == group_id) {
            group.members.push(var_name);
        }
    }
    groups.sort_by_key(|group| fold(&group.name));
    Ok(groups)
}

/// 按名字（大小写不敏感）找组。
pub(super) fn find_by_name(
    conn: &Connection,
    owner: &Owner<'_>,
    name: &str,
) -> rusqlite::Result<Option<SecretEnvGroup>> {
    let wanted = fold(name);
    Ok(list(conn, owner)?
        .into_iter()
        .find(|group| fold(&group.name) == wanted))
}

/// 追加后组里会有几个变量：已有成员 + 本批中尚不在组里的变量。
fn size_after(group: Option<&SecretEnvGroup>, names: &[String]) -> (usize, Vec<String>) {
    let current = group.map_or(&[][..], |group| group.members.as_slice());
    let adding: Vec<String> = names
        .iter()
        .filter(|name| !current.contains(name))
        .cloned()
        .collect();
    (current.len() + adding.len(), adding)
}

fn full_error(name: &str, current: usize, adding: &[String]) -> SecurityError {
    SecurityError::Validation(format!(
        "{}: 组「{name}」已有 {current} 个变量，追加 {adding:?} 后超过上限 {SECRET_ENV_GROUP_MAX}；\
         请换一个组名，或先在设置页把不用的变量移出该组",
        codes::SECRET_ENV_GROUP_FULL
    ))
}

/// 只读预检：把 `names` 放进组 `name` 是否会超上限（写钥匙串之前调用，超了就什么都不写）。
pub(super) fn check_capacity(
    conn: &Connection,
    owner: &Owner<'_>,
    name: &str,
    names: &[String],
) -> Result<(), SecurityError> {
    let group = find_by_name(conn, owner, name).map_err(db_error)?;
    let (after, adding) = size_after(group.as_ref(), names);
    if after > SECRET_ENV_GROUP_MAX {
        let current = after - adding.len();
        return Err(full_error(name, current, &adding));
    }
    Ok(())
}

/// 把变量放进组 `name`（不存在就新建，来源记 `source`）；变量原属别的组时移过来。
/// 超上限时整批拒绝、组表不变。返回组 id。
pub(super) fn assign(
    conn: &Connection,
    owner: &Owner<'_>,
    name: &str,
    names: &[String],
    description: &str,
    source: &str,
) -> Result<String, SecurityError> {
    let group = find_by_name(conn, owner, name).map_err(db_error)?;
    let (after, adding) = size_after(group.as_ref(), names);
    if after > SECRET_ENV_GROUP_MAX {
        return Err(full_error(name, after - adding.len(), &adding));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let group_id = match group {
        Some(group) => group.id,
        None => {
            let group_id = uuid::Uuid::new_v4().simple().to_string();
            conn.execute(
                "INSERT INTO secret_env_group
                 (auth_tenant_id, principal_key, group_id, name, description, source,
                  created_at_ms, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![
                    owner.tenant,
                    owner.principal,
                    group_id,
                    name,
                    description,
                    source,
                    now
                ],
            )
            .map_err(db_error)?;
            group_id
        }
    };
    let mut position: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), -1) FROM secret_env_group_member
             WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND group_id = ?3",
            params![owner.tenant, owner.principal, group_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    for var_name in &adding {
        position += 1;
        conn.execute(
            "INSERT OR REPLACE INTO secret_env_group_member
             (auth_tenant_id, principal_key, group_id, var_name, position)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![owner.tenant, owner.principal, group_id, var_name, position],
        )
        .map_err(db_error)?;
    }
    touch(conn, owner, &group_id, now)?;
    prune_empty(conn, owner)?;
    Ok(group_id)
}

fn touch(
    conn: &Connection,
    owner: &Owner<'_>,
    group_id: &str,
    now: i64,
) -> Result<(), SecurityError> {
    conn.execute(
        "UPDATE secret_env_group SET updated_at_ms = ?4
         WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND group_id = ?3",
        params![owner.tenant, owner.principal, group_id, now],
    )
    .map_err(db_error)?;
    Ok(())
}

/// 把变量移出所在组（回到未分组）；不在任何组的忽略。
pub(super) fn remove_members(
    conn: &Connection,
    owner: &Owner<'_>,
    names: &[String],
) -> Result<(), SecurityError> {
    for var_name in names {
        conn.execute(
            "DELETE FROM secret_env_group_member
             WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND var_name = ?3",
            params![owner.tenant, owner.principal, var_name],
        )
        .map_err(db_error)?;
    }
    prune_empty(conn, owner)
}

fn exists(conn: &Connection, owner: &Owner<'_>, group_id: &str) -> Result<(), SecurityError> {
    name_of(conn, owner, group_id).map(drop)
}

/// 组 id → 当前组名；组不存在（可能已被解散）回 `SECRET_ENV_GROUP_NOT_FOUND`。
pub(super) fn name_of(
    conn: &Connection,
    owner: &Owner<'_>,
    group_id: &str,
) -> Result<String, SecurityError> {
    let found = conn
        .query_row(
            "SELECT name FROM secret_env_group
             WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND group_id = ?3",
            params![owner.tenant, owner.principal, group_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    found.ok_or_else(|| {
        SecurityError::Validation(format!(
            "{}: 组 `{group_id}` 不存在（可能已被解散）",
            codes::SECRET_ENV_GROUP_NOT_FOUND
        ))
    })
}

pub(super) fn rename(
    conn: &Connection,
    owner: &Owner<'_>,
    group_id: &str,
    name: &str,
) -> Result<(), SecurityError> {
    exists(conn, owner, group_id)?;
    if let Some(other) = find_by_name(conn, owner, name).map_err(db_error)? {
        if other.id != group_id {
            return Err(SecurityError::Validation(format!(
                "{}: 已有名为「{}」的组（组名不区分大小写）",
                codes::SECRET_ENV_GROUP_NAME_TAKEN,
                other.name
            )));
        }
    }
    conn.execute(
        "UPDATE secret_env_group SET name = ?4
         WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND group_id = ?3",
        params![owner.tenant, owner.principal, group_id, name],
    )
    .map_err(db_error)?;
    touch(conn, owner, group_id, chrono::Utc::now().timestamp_millis())
}

/// 解散组：先删成员行再删组（不依赖外键级联），变量本身不动。
pub(super) fn dissolve(
    conn: &Connection,
    owner: &Owner<'_>,
    group_id: &str,
) -> Result<(), SecurityError> {
    exists(conn, owner, group_id)?;
    for table in ["secret_env_group_member", "secret_env_group"] {
        conn.execute(
            &format!(
                "DELETE FROM {table} WHERE auth_tenant_id = ?1 AND principal_key = ?2 AND group_id = ?3"
            ),
            params![owner.tenant, owner.principal, group_id],
        )
        .map_err(db_error)?;
    }
    Ok(())
}

/// 删掉没有成员的组（「未分组」不建行，空组不保留）。
pub(super) fn prune_empty(conn: &Connection, owner: &Owner<'_>) -> Result<(), SecurityError> {
    conn.execute(
        "DELETE FROM secret_env_group
         WHERE auth_tenant_id = ?1 AND principal_key = ?2
           AND group_id NOT IN (
               SELECT group_id FROM secret_env_group_member
               WHERE auth_tenant_id = ?1 AND principal_key = ?2)",
        params![owner.tenant, owner.principal],
    )
    .map_err(db_error)?;
    Ok(())
}
