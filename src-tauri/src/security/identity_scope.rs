//! 后端登录身份 → 本地存储作用域的解析。
//!
//! 本地数据根路径由 `scope_user_id`/`scope_tenant_id` 推导，而不是直接用后端当前
//! 下发的账号 ID：后端账号 ID 形态已经变过一次（整数 uid → `user_uuid`），直接用
//! 新 ID 求哈希会把老用户送进一个空目录，历史会话、技能、记忆全部"消失"。
//!
//! 解析顺序（命中即停，且每一步都不允许把别人已认领的目录判给当前账号）：
//!
//! 1. `identity_scope_alias`：本账号在本租户下已经解析过，直接沿用；
//! 2. 上一次持久化的身份就是本账号**且同租户**（或它的旧 ID）；
//! 3. **本账号在本租户下的目录已存在**：`tenants/<tenant>/users/<hash(id)>/user.db`
//!    在盘上，这就是旧版本一直在用的目录，直接沿用；
//! 4. 后端仍下发旧 ID 时，用旧 ID 求哈希找唯一存在的旧目录；
//! 5. **登录名认领**：在 `identity_scope_owner` 记录、上一次持久化身份、以及各用户
//!    目录的 `.claimed_by_account` 标记中，找 keyring 会话/归属记录里登录名与当前
//!    登录名一致的旧作用域；唯一命中才认领，多个候选一律不猜；
//! 6. 以上都没有：新账号，用当前 ID 开新目录。
//!
//! 租户隔离不变量：**同一个后端账号 ID 在不同租户下的目录永远不互相认领**。
//! 跨租户认领只在 ID 形态变更（旧整数 uid → `user_uuid`）时发生，且只允许从当前
//! 租户或 `default` 租户接回。0.4.0 首版缺少第 3 步且第 2/5 步不看租户，多企业
//! 用户登录 A 企业会被送进 B 企业或 `default` 的目录，表现为"历史全部丢失"；
//! 这类跨租户同 ID 别名一旦落库，这里在读取时直接丢弃并重新解析。

use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use super::auth::{user_id_to_hash, ActiveIdentity};
use super::error::SecurityError;
use crate::state::paths::{CLAIMED_BY_ACCOUNT, DEFAULT_TENANT_ID, TENANTS, USERS};
use crate::storage::db::USER_DB_FILE;

/// 登录身份之外可用于找回旧数据根的线索。
#[derive(Debug, Clone, Copy, Default)]
pub struct ScopeHints<'a> {
    /// 后端仍下发的历史账号 ID（当前生产 JWT 不再携带，保留为向前兼容通道）。
    pub legacy_backend_user_id: Option<&'a str>,
    /// 本次登录使用的登录名；用于与旧作用域记录的登录名比对。
    pub username: Option<&'a str>,
    /// Stable issuer and principal kind are required for new v2 scopes. Omission is
    /// accepted only for legacy callers and therefore never creates a v2 mapping.
    pub auth_issuer: Option<&'a str>,
    pub principal_kind: Option<crate::security::principal::PrincipalKind>,
}

/// 查询 `(tenant_id, user_hash)` keyring 会话槽记录的登录名；不存在返回 `None`。
///
/// 通过闭包注入，`AuthManager` 不直接依赖 OS keyring，测试可以纯内存构造。
pub type SessionUsernameLookup<'a> = &'a dyn Fn(&str, &str) -> Option<String>;

/// 解析出的存储作用域与来源（来源只用于日志）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedScope {
    pub scope_user_id: String,
    pub scope_tenant_id: String,
    pub origin: ScopeOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScopeOrigin {
    Alias,
    PreviousIdentity,
    /// 本账号在本租户下的目录已经存在，直接沿用（旧版本的默认路径）。
    ExistingRoot,
    LegacyId,
    UsernameClaim,
    Fresh,
}

impl ScopeOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Alias => "alias",
            Self::PreviousIdentity => "previous_identity",
            Self::ExistingRoot => "existing_root",
            Self::LegacyId => "legacy_id",
            Self::UsernameClaim => "username_claim",
            Self::Fresh => "fresh",
        }
    }
}

pub struct ScopeResolver<'a> {
    pub conn: &'a Connection,
    pub config_dir: &'a Path,
    pub backend_user_id: &'a str,
    pub tenant_id: &'a str,
    pub previous: Option<&'a ActiveIdentity>,
    pub hints: ScopeHints<'a>,
    pub session_username: SessionUsernameLookup<'a>,
}

impl ScopeResolver<'_> {
    pub fn resolve(&self) -> Result<ResolvedScope, SecurityError> {
        if let Some((user, tenant)) = self.persisted_alias()? {
            if self.crosses_tenant_for_same_id(&user, &tenant) {
                self.drop_cross_tenant_alias()?;
            } else {
                return Ok(resolved(user, tenant, ScopeOrigin::Alias));
            }
        }
        if let Some(previous) = self.previous.filter(|value| {
            let same_account_same_tenant =
                value.backend_user_id == self.backend_user_id && value.tenant_id == self.tenant_id;
            let legacy_id_of_this_account =
                self.hints.legacy_backend_user_id == Some(value.backend_user_id.as_str());
            (same_account_same_tenant || legacy_id_of_this_account)
                && !self.crosses_tenant_for_same_id(&value.scope_user_id, &value.scope_tenant_id)
        }) {
            return Ok(resolved(
                previous.scope_user_id.clone(),
                previous.scope_tenant_id.clone(),
                ScopeOrigin::PreviousIdentity,
            ));
        }
        if self.scope_root_has_database(self.backend_user_id, self.tenant_id) {
            return Ok(resolved(
                self.backend_user_id.to_owned(),
                self.tenant_id.to_owned(),
                ScopeOrigin::ExistingRoot,
            ));
        }
        if let Some(legacy_id) = self.hints.legacy_backend_user_id {
            if let Some((user, tenant)) = self.find_unique_existing_scope(legacy_id) {
                if !self.owned_by_other(&user, &tenant)? {
                    return Ok(resolved(user, tenant, ScopeOrigin::LegacyId));
                }
            }
        }
        if let Some((user, tenant)) = self.claim_by_username()? {
            return Ok(resolved(user, tenant, ScopeOrigin::UsernameClaim));
        }
        Ok(resolved(
            self.backend_user_id.to_owned(),
            self.tenant_id.to_owned(),
            ScopeOrigin::Fresh,
        ))
    }

    /// 候选作用域是否是"同一个账号 ID、另一个租户"的目录。
    ///
    /// 这种目录属于同一个人在别的企业下的数据；沿用它会把 A 企业的会话历史换成 B 企业
    /// 的，违反租户隔离，也正是"历史丢失"报告的直接来源。任何步骤都不得选中它。
    fn crosses_tenant_for_same_id(&self, scope_user_id: &str, scope_tenant_id: &str) -> bool {
        scope_user_id == self.backend_user_id && scope_tenant_id != self.tenant_id
    }

    /// 跨租户认领只服务于 ID 形态变更：旧目录必须在当前租户或 `default` 租户下。
    fn tenant_is_claimable(&self, scope_tenant_id: &str) -> bool {
        scope_tenant_id == self.tenant_id || scope_tenant_id == DEFAULT_TENANT_ID
    }

    /// 删除 0.4.0 首版留下的跨租户同 ID 别名，让本次登录重新解析。
    fn drop_cross_tenant_alias(&self) -> Result<(), SecurityError> {
        tracing::warn!(
            code = "SCOPE_ALIAS_CROSS_TENANT_DROPPED",
            "persisted scope alias pointed the account at another tenant's root; discarding it"
        );
        self.conn
            .execute(
                "DELETE FROM identity_scope_alias \
                 WHERE backend_user_id = ?1 AND tenant_id = ?2",
                params![self.backend_user_id, self.tenant_id],
            )
            .map_err(|e| SecurityError::Validation(format!("drop identity scope alias: {e}")))?;
        Ok(())
    }

    fn persisted_alias(&self) -> Result<Option<(String, String)>, SecurityError> {
        self.conn
            .query_row(
                "SELECT scope_user_id, scope_tenant_id FROM identity_scope_alias \
                 WHERE backend_user_id = ?1 AND tenant_id = ?2",
                params![self.backend_user_id, self.tenant_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| SecurityError::Validation(format!("read identity scope alias: {e}")))
    }

    /// 该作用域是否已被**另一个**后端账号认领。
    ///
    /// 同一账号在不同企业下复用同一作用域是合法的；作用域原主人的自映射行
    /// （`backend_user_id == scope_user_id`，旧 ID 时代留下）也不是竞争者。只有第三个
    /// `backend_user_id` 已经指向这里才算占用。
    fn owned_by_other(
        &self,
        scope_user_id: &str,
        scope_tenant_id: &str,
    ) -> Result<bool, SecurityError> {
        let owner = self
            .conn
            .query_row(
                "SELECT backend_user_id FROM identity_scope_alias \
                 WHERE scope_user_id = ?1 AND scope_tenant_id = ?2 \
                   AND backend_user_id <> ?3 AND backend_user_id <> scope_user_id \
                 LIMIT 1",
                params![scope_user_id, scope_tenant_id, self.backend_user_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| SecurityError::Validation(format!("read identity scope owner: {e}")))?;
        if owner.is_some() {
            tracing::warn!(
                code = "SCOPE_CLAIM_OWNED_BY_OTHER_ACCOUNT",
                "candidate storage scope is already linked to another backend account; not adopting"
            );
        }
        Ok(owner.is_some())
    }

    fn find_unique_existing_scope(&self, legacy_user_id: &str) -> Option<(String, String)> {
        let user_hash = user_id_to_hash(legacy_user_id);
        let mut matches = std::fs::read_dir(self.config_dir.join(TENANTS))
            .ok()?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let tenant_id = entry.file_name().to_string_lossy().into_owned();
                let root = entry.path().join(USERS).join(&user_hash);
                root.join(USER_DB_FILE)
                    .is_file()
                    .then_some((legacy_user_id.to_owned(), tenant_id))
            });
        let found = matches.next()?;
        matches.next().is_none().then_some(found)
    }

    /// 用登录名认领旧作用域。
    ///
    /// 候选来源：`identity_scope_owner` 记录、上一次持久化身份、目录 `.claimed_by_account`
    /// 标记；后两者必须由该作用域 keyring 会话里的登录名佐证。候选去重后**唯一**才
    /// 认领；空登录名、多个候选、候选已被他人认领，都退回"新账号"。
    ///
    /// 同一账号 ID 在其他租户下的目录、以及既不属于当前租户也不属于 `default` 的
    /// 目录，一律不进候选：前者是别的企业的数据，后者不可能是本租户的旧数据。
    fn claim_by_username(&self) -> Result<Option<(String, String)>, SecurityError> {
        let Some(username) = normalized_username(self.hints.username) else {
            return Ok(None);
        };
        let mut candidates: Vec<(String, String)> = Vec::new();
        let mut push = |candidate: (String, String)| {
            if !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        };

        for owned in self.recorded_owner_scopes(&username)? {
            push(owned);
        }
        if let Some(previous) = self
            .previous
            .filter(|value| value.backend_user_id != self.backend_user_id)
        {
            if self.session_username_matches(
                &previous.tenant_id,
                &previous.scope_user_id,
                &username,
            ) || self.session_username_matches(
                &previous.scope_tenant_id,
                &previous.scope_user_id,
                &username,
            ) {
                push((
                    previous.scope_user_id.clone(),
                    previous.scope_tenant_id.clone(),
                ));
            }
        }
        for (scope_user_id, scope_tenant_id) in self.claimed_roots() {
            if self.session_username_matches(&scope_tenant_id, &scope_user_id, &username) {
                push((scope_user_id, scope_tenant_id));
            }
        }

        candidates.retain(|(user, tenant)| {
            user != self.backend_user_id
                && self.tenant_is_claimable(tenant)
                && self.scope_root_has_database(user, tenant)
        });
        match candidates.as_slice() {
            [] => Ok(None),
            [(user, tenant)] => {
                if self.owned_by_other(user, tenant)? {
                    return Ok(None);
                }
                Ok(Some((user.clone(), tenant.clone())))
            }
            many => {
                tracing::warn!(
                    code = "SCOPE_CLAIM_AMBIGUOUS",
                    candidates = many.len(),
                    "multiple legacy storage scopes match the login name; refusing to guess"
                );
                Ok(None)
            }
        }
    }

    fn recorded_owner_scopes(
        &self,
        username_lower: &str,
    ) -> Result<Vec<(String, String)>, SecurityError> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT scope_user_id, scope_tenant_id FROM identity_scope_owner \
                 WHERE username_lower = ?1 ORDER BY recorded_at",
            )
            .map_err(|e| SecurityError::Validation(format!("read identity scope owner: {e}")))?;
        let rows = statement
            .query_map(params![username_lower], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| SecurityError::Validation(format!("read identity scope owner: {e}")))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| SecurityError::Validation(format!("read identity scope owner: {e}")))
    }

    fn session_username_matches(
        &self,
        tenant_id: &str,
        scope_user_id: &str,
        username_lower: &str,
    ) -> bool {
        (self.session_username)(tenant_id, &user_id_to_hash(scope_user_id))
            .as_deref()
            .and_then(|value| normalized_username(Some(value)))
            .is_some_and(|value| value == username_lower)
    }

    fn scope_root_has_database(&self, scope_user_id: &str, scope_tenant_id: &str) -> bool {
        self.config_dir
            .join(TENANTS)
            .join(scope_tenant_id)
            .join(USERS)
            .join(user_id_to_hash(scope_user_id))
            .join(USER_DB_FILE)
            .is_file()
    }

    /// 扫描 `tenants/*/users/*/.claimed_by_account`，取回标记里的 `backend_user_id`。
    /// 标记里的 ID 必须与目录名哈希一致，否则视为损坏标记跳过。
    fn claimed_roots(&self) -> Vec<(String, String)> {
        let mut roots = Vec::new();
        let Ok(tenants) = std::fs::read_dir(self.config_dir.join(TENANTS)) else {
            return roots;
        };
        for tenant in tenants.filter_map(Result::ok) {
            let tenant_id = tenant.file_name().to_string_lossy().into_owned();
            let Ok(users) = std::fs::read_dir(tenant.path().join(USERS)) else {
                continue;
            };
            for user in users.filter_map(Result::ok) {
                let dir_hash = user.file_name().to_string_lossy().into_owned();
                let Some(backend_user_id) =
                    claimed_backend_user_id(&user.path().join(CLAIMED_BY_ACCOUNT))
                else {
                    continue;
                };
                if user_id_to_hash(&backend_user_id) == dir_hash {
                    roots.push((backend_user_id, tenant_id.clone()));
                }
            }
        }
        roots
    }
}

/// 记录 `username` 对某存储作用域的归属（幂等）。
pub fn record_scope_owner(
    conn: &Connection,
    username: &str,
    scope_user_id: &str,
    scope_tenant_id: &str,
) -> Result<(), SecurityError> {
    let Some(username_lower) = normalized_username(Some(username)) else {
        return Ok(());
    };
    conn.execute(
        "INSERT INTO identity_scope_owner \
         (username_lower, scope_user_id, scope_tenant_id, recorded_at) \
         VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(username_lower, scope_user_id, scope_tenant_id) DO NOTHING",
        params![
            username_lower,
            scope_user_id,
            scope_tenant_id,
            Utc::now().to_rfc3339()
        ],
    )
    .map_err(|e| SecurityError::Validation(format!("write identity scope owner: {e}")))?;
    Ok(())
}

fn normalized_username(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim();
    (!trimmed.is_empty() && trimmed.len() <= 256).then(|| trimmed.to_ascii_lowercase())
}

fn claimed_backend_user_id(marker: &Path) -> Option<String> {
    let content = std::fs::read_to_string(marker).ok()?;
    content.lines().find_map(|line| {
        line.strip_prefix("backend_user_id:")
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    })
}

fn resolved(scope_user_id: String, scope_tenant_id: String, origin: ScopeOrigin) -> ResolvedScope {
    ResolvedScope {
        scope_user_id,
        scope_tenant_id,
        origin,
    }
}
