//! 旧 `index.json` 分组串 → v66 组表的一次性懒转换（Q-84）。
//!
//! v66 没有登记为数据转换版本（升级前不做快照）：开库迁移只建表，转换推迟到该作用域
//! 第一次构造 [`SecretEnvStore`](super::SecretEnvStore) 时（列表、录入、注入、`secret_group`
//! 展开都要先经过它）。规则：
//!
//! - `index.json` 只读，永不写回；
//! - 按去首尾空白后的 `group` 串精确分桶；缺失、空串、非字符串归未分组；
//! - 跳过非法变量名、代码托管令牌、已在组表里的变量；组名去控制字符、截到 64 字符；
//! - 一桶超过 [`SECRET_ENV_GROUP_MAX`] 个时按变量名取前几个，其余归未分组；
//!   折叠后同名的两桶合并，放不下的同样归未分组；来源记 `migrated`；
//! - 完成标记写在 `runtime_state`（与组行同一个 IMMEDIATE 事务）：`done` / `absent`（没有索引文件）
//!   / `corrupt`（索引坏了，全部未分组，只记字节数）。有标记后旧 `group` 字段不再参与分组；
//! - 其它读文件错误（权限等）返回错误、不写标记，下次再试。

use super::super::{index, validate_name};
use super::SECRET_ENV_GROUP_NAME_MAX_CHARS;
use super::{db_error, fold, is_token, store, GROUP_SOURCE_MIGRATED, SECRET_ENV_GROUP_MAX};
use crate::security::error::SecurityError;
use crate::state::AccountScopeSnapshot;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::user_schema::{runtime_get, runtime_set};
use rusqlite::Transaction;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::{Mutex, MutexGuard};

const MARKER_PREFIX: &str = "secret_env_group_migrated";
pub(crate) const MARKER_DONE: &str = "done";
pub(crate) const MARKER_ABSENT: &str = "absent";
pub(crate) const MARKER_CORRUPT: &str = "corrupt";

/// 一次转换的结果（测试与日志用，不含变量值）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// 本次没有转换：标记早已写过（别的线程或进程先完成了）。
    AlreadyDone,
    /// 本次写下了标记；`marker` 为 `done` / `absent` / `corrupt`。
    Converted {
        marker: &'static str,
        groups: usize,
        members: usize,
        ungrouped: usize,
    },
}

pub(crate) fn marker_key(scope: &AccountScopeSnapshot) -> String {
    format!(
        "{MARKER_PREFIX}:{}:{}",
        scope.auth_tenant_id, scope.principal_key
    )
}

/// 进程内已确认完成的作用域（`user_root` + 标记键），避免每次构造都开事务。
fn done_cache() -> MutexGuard<'static, BTreeSet<String>> {
    static DONE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    DONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 确保该作用域已转换（有进程内缓存）。
pub(in crate::security::secret_env) fn ensure(
    scope: &AccountScopeSnapshot,
) -> Result<(), SecurityError> {
    let cache_key = format!("{}|{}", scope.user_root.display(), marker_key(scope));
    if done_cache().contains(&cache_key) {
        return Ok(());
    }
    run(scope)?;
    done_cache().insert(cache_key);
    Ok(())
}

enum Legacy {
    Absent,
    Corrupt {
        bytes: usize,
    },
    /// （变量名，去空白后的组串）。
    Parsed(Vec<(String, Option<String>)>),
}

fn read_legacy(scope: &AccountScopeSnapshot) -> Result<Legacy, SecurityError> {
    let bytes = match std::fs::read(index::path(&scope.user_root)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Legacy::Absent),
        Err(error) => {
            return Err(SecurityError::Validation(format!(
                "secret env group migration: {error}"
            )))
        }
    };
    let entries = serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|value| value.get("entries").and_then(Value::as_array).cloned());
    let Some(entries) = entries else {
        return Ok(Legacy::Corrupt { bytes: bytes.len() });
    };
    Ok(Legacy::Parsed(
        entries
            .iter()
            .filter_map(|item| {
                let name = item.get("name")?.as_str()?.to_owned();
                let group = item
                    .get("group")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|group| !group.is_empty())
                    .map(str::to_owned);
                Some((name, group))
            })
            .collect(),
    ))
}

/// 旧组串 → 组名：去控制字符、去首尾空白、截到上限；为空则归未分组。
fn group_name(raw: &str) -> Option<String> {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    let name: String = cleaned
        .trim()
        .chars()
        .take(SECRET_ENV_GROUP_NAME_MAX_CHARS)
        .collect();
    let name = name.trim().to_owned();
    (!name.is_empty()).then_some(name)
}

/// 不带缓存的一次转换（测试直接调用）；同进程经 `index::lock` 串行，跨进程靠事务内查标记。
pub(crate) fn run(scope: &AccountScopeSnapshot) -> Result<Outcome, SecurityError> {
    let key = marker_key(scope);
    let owner = store::Owner {
        tenant: &scope.auth_tenant_id,
        principal: &scope.principal_key,
    };
    let _lock = index::lock();
    let conn = crate::storage::db::open_user_db(&scope.user_root).map_err(db_error)?;
    let outcome = immediate_with_retry_as(&conn, |tx| convert(tx, scope, &owner, &key), db_error)?;
    if let Outcome::Converted {
        marker,
        groups,
        members,
        ungrouped,
    } = &outcome
    {
        tracing::info!(
            marker,
            groups,
            members,
            ungrouped,
            "secret env groups migrated from legacy index"
        );
    }
    Ok(outcome)
}

fn convert(
    tx: &Transaction<'_>,
    scope: &AccountScopeSnapshot,
    owner: &store::Owner<'_>,
    key: &str,
) -> Result<Outcome, SecurityError> {
    if runtime_get(tx, key).map_err(db_error)?.is_some() {
        return Ok(Outcome::AlreadyDone);
    }
    let (marker, legacy) = match read_legacy(scope)? {
        Legacy::Absent => (MARKER_ABSENT, Vec::new()),
        Legacy::Corrupt { bytes } => {
            tracing::warn!(
                bytes,
                "secret env legacy index unreadable; all variables stay ungrouped"
            );
            (MARKER_CORRUPT, Vec::new())
        }
        Legacy::Parsed(entries) => (MARKER_DONE, entries),
    };
    let mut seen = HashSet::new();
    let mut buckets: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut ungrouped = 0;
    for (name, group) in legacy {
        if validate_name(&name).is_err() || is_token(&name) || !seen.insert(name.clone()) {
            continue;
        }
        match group.as_deref().and_then(group_name) {
            Some(group) => buckets.entry(group).or_default().push(name),
            None => ungrouped += 1,
        }
    }
    let (mut groups, mut members) = (0, 0);
    for (group, mut names) in buckets {
        names.sort();
        let existing = store::list(tx, owner).map_err(db_error)?;
        let taken: HashSet<&String> = existing.iter().flat_map(|g| g.members.iter()).collect();
        names.retain(|name| !taken.contains(name));
        let current = existing
            .iter()
            .find(|g| fold(&g.name) == fold(&group))
            .map_or(0, |g| g.members.len());
        let room = SECRET_ENV_GROUP_MAX.saturating_sub(current);
        let overflow = names.len().saturating_sub(room);
        names.truncate(room);
        ungrouped += overflow;
        if names.is_empty() {
            continue;
        }
        if current == 0 {
            groups += 1;
        }
        members += names.len();
        store::assign(tx, owner, &group, &names, "", GROUP_SOURCE_MIGRATED)?;
    }
    runtime_set(tx, key, marker).map_err(db_error)?;
    Ok(Outcome::Converted {
        marker,
        groups,
        members,
        ungrouped,
    })
}
