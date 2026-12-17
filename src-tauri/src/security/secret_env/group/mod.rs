//! 密钥变量命名分组（Q-84）：组表在 user.db（v66，结构见
//! [`crate::storage::db::secret_env_group_schema`]），这里是读写规则。
//!
//! - 一个变量最多属于一个组；「未分组」是虚拟组，不建行；组空了自动删除；
//! - 组名在作用域内大小写不敏感唯一（比较用 [`fold`]，库里另有 `COLLATE NOCASE` 兜底）；
//! - 每组最多 [`SECRET_ENV_GROUP_MAX`] 个变量，超出时整批拒绝（[`codes::SECRET_ENV_GROUP_FULL`]）；
//! - 解散组只删组与成员行，变量值与元数据不动；
//! - 代码托管令牌（`GH_TOKEN` / `GITLAB_TOKEN`）不参与分组；
//! - 旧 `index.json` 的 `group` 串在该作用域第一次访问时一次性转换进组表（[`migrate`]）。

mod expand;
pub(super) mod migrate;
mod store;
mod write;

#[cfg(test)]
mod migrate_tests;
#[cfg(test)]
mod tests;

use super::codes;
use super::index;
use super::{validate_names, SecretEnvEntry, SecretEnvStore, MAX_ENTRIES};
use super::{SECRET_ENV_GROUP_MAX, SECRET_ENV_GROUP_NAME_MAX_CHARS};
use crate::security::error::SecurityError;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::open_user_db;
use rusqlite::{Connection, Transaction};
use serde::Serialize;

pub use crate::storage::db::secret_env_group_schema::{
    GROUP_SOURCE_MIGRATED, GROUP_SOURCE_REQUEST, GROUP_SOURCE_SETTINGS,
};

/// 一个命名组（含成员变量名，按加入顺序）。网关列表随条目一起返回给 sidecar。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretEnvGroup {
    pub id: String,
    pub name: String,
    pub description: String,
    pub members: Vec<String>,
}

/// 组名规范化：去首尾空白，1~[`SECRET_ENV_GROUP_NAME_MAX_CHARS`] 个字符，不含控制字符。
pub fn normalize_name(raw: &str) -> Result<String, SecurityError> {
    let name = raw.trim();
    let count = name.chars().count();
    if count == 0 || count > SECRET_ENV_GROUP_NAME_MAX_CHARS || name.chars().any(char::is_control) {
        return Err(SecurityError::Validation(format!(
            "{}: 组名须为 1~{SECRET_ENV_GROUP_NAME_MAX_CHARS} 个字符且不含控制字符",
            codes::SECRET_ENV_GROUP_NAME_INVALID
        )));
    }
    Ok(name.to_owned())
}

/// 组名比较用的折叠形式（大小写不敏感）。
pub(crate) fn fold(name: &str) -> String {
    name.trim().to_lowercase()
}

fn db_error(error: rusqlite::Error) -> SecurityError {
    SecurityError::Validation(format!("secret env group: {error}"))
}

fn is_token(name: &str) -> bool {
    crate::cicd::token_env::token_env(name).is_some()
}

/// 列表条目的分组以组表为准：成员填组名与组 id，非成员清空（旧 `index.json` 的组串不再生效）。
pub(super) fn annotate(entry: &mut SecretEnvEntry, groups: &[SecretEnvGroup]) {
    let group = groups
        .iter()
        .find(|group| group.members.iter().any(|member| member == &entry.name));
    entry.group = group.map(|group| group.name.clone());
    entry.group_id = group.map(|group| group.id.clone());
}

impl SecretEnvStore<'_> {
    fn owner(&self) -> store::Owner<'_> {
        store::Owner {
            tenant: &self.scope.auth_tenant_id,
            principal: &self.scope.principal_key,
        }
    }

    fn db(&self) -> Result<Connection, SecurityError> {
        open_user_db(&self.scope.user_root).map_err(db_error)
    }

    /// 在一个 IMMEDIATE 事务里改组表（跨进程也串行，撞锁争用整体重做）；同进程另由 `index::lock` 串行。
    fn in_tx<T>(
        &self,
        mut run: impl FnMut(&Transaction<'_>, &store::Owner<'_>) -> Result<T, SecurityError>,
    ) -> Result<T, SecurityError> {
        let conn = self.db()?;
        let owner = self.owner();
        immediate_with_retry_as(&conn, |tx| run(tx, &owner), db_error)
    }

    /// 当前作用域的全部组（按名字排序，成员按加入顺序）。
    pub fn groups(&self) -> Result<Vec<SecretEnvGroup>, SecurityError> {
        store::list(&self.db()?, &self.owner()).map_err(db_error)
    }

    /// 组改名；新名与另一个组重名（大小写不敏感）时拒绝。
    pub fn rename_group(&self, group_id: &str, name: &str) -> Result<(), SecurityError> {
        let name = normalize_name(name)?;
        let _lock = index::lock();
        self.in_tx(|tx, owner| store::rename(tx, owner, group_id, &name))?;
        tracing::info!(group_id, "secret env group renamed");
        Ok(())
    }

    /// 把变量移入指定组（按名字找，不存在就新建），`None` 表示移到未分组。目标组放不下时整批不动。
    pub fn move_to_group(
        &self,
        names: &[String],
        group: Option<&str>,
    ) -> Result<(), SecurityError> {
        let group = group.map(normalize_name).transpose()?;
        let _lock = index::lock();
        self.ensure_movable(names)?;
        self.in_tx(|tx, owner| match &group {
            Some(group) => {
                store::assign(tx, owner, group, names, "", GROUP_SOURCE_SETTINGS).map(drop)
            }
            None => store::remove_members(tx, owner, names),
        })?;
        tracing::info!(names = ?names, grouped = group.is_some(), "secret env group members moved");
        Ok(())
    }

    /// 把变量移进 id 为 `group_id` 的已有组。按 id 取组名和移动在同一把锁、同一个事务里，
    /// 两步之间组被别处改名也不会误建新组；组不存在（已被解散）回 `SECRET_ENV_GROUP_NOT_FOUND`。
    pub fn move_to_group_id(&self, names: &[String], group_id: &str) -> Result<(), SecurityError> {
        let _lock = index::lock();
        self.ensure_movable(names)?;
        self.in_tx(|tx, owner| {
            let name = store::name_of(tx, owner, group_id)?;
            store::assign(tx, owner, &name, names, "", GROUP_SOURCE_SETTINGS).map(drop)
        })?;
        tracing::info!(names = ?names, group_id, "secret env group members moved by id");
        Ok(())
    }

    /// 移动前的校验（调用方已持有 `index::lock`）：名字合法、变量存在且不是代码托管令牌。
    fn ensure_movable(&self, names: &[String]) -> Result<(), SecurityError> {
        validate_names(names, MAX_ENTRIES)?;
        let known = index::read(&self.scope.user_root)?;
        if let Some(name) = names
            .iter()
            .find(|name| is_token(name) || !known.iter().any(|entry| &entry.name == *name))
        {
            return Err(SecurityError::Validation(format!(
                "SECRET_ENV_UNAVAILABLE: `{name}` 不存在或是代码托管令牌，不能分组"
            )));
        }
        Ok(())
    }

    /// 删除变量后清掉它们的成员行（调用方已持有 `index::lock`）。
    pub(super) fn forget_members(&self, names: &[String]) -> Result<(), SecurityError> {
        self.in_tx(|tx, owner| store::remove_members(tx, owner, names))
    }

    /// 解散组：只删组与成员关系，变量值与元数据保留，成员回到未分组。
    pub fn dissolve_group(&self, group_id: &str) -> Result<(), SecurityError> {
        let _lock = index::lock();
        self.in_tx(|tx, owner| store::dissolve(tx, owner, group_id))?;
        tracing::info!(group_id, "secret env group dissolved");
        Ok(())
    }
}
