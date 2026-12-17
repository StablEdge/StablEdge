//! 候选目录的归属判定（0.4.5 P0：数据找回只允许恢复本人目录）。
//!
//! 「本人」只有一条判定：候选目录所在的 scope 租户与当前账号容器的租户相同，**且**
//! 目录能反查出的后端账号 ID 与当前登录账号的后端账号 ID 相同。任何一侧缺线索
//! （未登录、目录没有后端账号 ID 标签、v0 扁平目录）都按「不是本人」处理（fail-closed）。
//! 登录名、目录哈希不再作为归属依据：它们既不能区分租户，也可能被别的账号复用。
//!
//! 扫描（只返回本人目录）与 inspect / approve / apply（宿主侧强制校验）都只调用
//! [`is_current_account_source`]，不另写判定。

use super::scan::CandidateRoot;
use crate::security::auth::user_id_to_hash;
use crate::state::paths::CLAIMED_BY_ACCOUNT;
use crate::state::{AccountScopeSnapshot, LOCAL_AUTH_TENANT_ID};
use crate::storage::db::open_system_db;
use std::collections::HashMap;
use std::path::Path;

/// `.claimed_by_account` 里记录后端账号 ID 的行前缀。
const CLAIMED_BACKEND_USER_ID_PREFIX: &str = "backend_user_id:";

/// 当前登录账号的归属坐标。
#[derive(Debug, Clone, Default)]
pub(super) struct CurrentAccount {
    /// 当前账号容器所在的 scope 租户目录名（`tenants/<tenant_id>/users/...`）。
    pub tenant_id: String,
    /// 当前登录的后端账号 ID；本机账号（未登录）为 `None`。
    pub backend_user_id: Option<String>,
}

impl CurrentAccount {
    /// 从同一份作用域快照取坐标，保证租户与账号 ID 来自同一时刻。
    ///
    /// `AccountScopeSnapshot::user_id` 在登录态下就是 `ActiveIdentity::backend_user_id`
    /// （见 `state::account_scope::resolve_account_scope`）；本机账号时它是设备 ID，
    /// 不是后端账号 ID，因此按未登录处理。
    ///
    /// 这里只做目录归属匹配，不作为鉴权主体。
    pub(super) fn from_snapshot(snapshot: &AccountScopeSnapshot) -> Self {
        let signed_in = snapshot.auth_tenant_id != LOCAL_AUTH_TENANT_ID;
        Self {
            tenant_id: snapshot.storage_tenant_key.clone(),
            backend_user_id: signed_in.then(|| snapshot.user_id.clone()),
        }
    }
}

/// 唯一的归属判定：同 scope 租户且同后端账号 ID 才算本人，其余一律不是。
pub(super) fn is_current_account_source(
    current: &CurrentAccount,
    candidate: &CandidateRoot,
    candidate_backend_user_id: Option<&str>,
) -> bool {
    if candidate.legacy_flat {
        return false;
    }
    let Some(current_user_id) = non_empty(current.backend_user_id.as_deref()) else {
        return false;
    };
    let Some(candidate_user_id) = non_empty(candidate_backend_user_id) else {
        return false;
    };
    !current.tenant_id.is_empty()
        && candidate.tenant_id == current.tenant_id
        && candidate_user_id == current_user_id
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

/// `system.db` 里能给目录贴上的归属标签。
#[derive(Default)]
pub(super) struct OwnerLabels {
    /// `(scope_tenant_id, user_hash)` → 曾登录过该目录的登录名（按 `recorded_at` 升序，
    /// 展示取最后一条）。只用于展示本人条目，不参与归属判定。
    usernames: HashMap<(String, String), Vec<String>>,
    /// `(scope_tenant_id, user_hash)` → 后端账号 ID。
    backend_ids: HashMap<(String, String), String>,
}

impl OwnerLabels {
    pub(super) fn load(config_dir: &Path) -> Self {
        let mut labels = Self::default();
        let Ok(conn) = open_system_db(config_dir) else {
            return labels;
        };
        if let Ok(mut stmt) = conn.prepare(
            "SELECT username_lower, scope_user_id, scope_tenant_id FROM identity_scope_owner \
             ORDER BY recorded_at",
        ) {
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            });
            if let Ok(rows) = rows {
                for (username, scope_user_id, scope_tenant_id) in rows.flatten() {
                    labels
                        .usernames
                        .entry((scope_tenant_id, user_id_to_hash(&scope_user_id)))
                        .or_default()
                        .push(username);
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT backend_user_id, scope_user_id, scope_tenant_id FROM identity_scope_alias",
        ) {
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            });
            if let Ok(rows) = rows {
                for (backend_user_id, scope_user_id, scope_tenant_id) in rows.flatten() {
                    labels.backend_ids.insert(
                        (scope_tenant_id, user_id_to_hash(&scope_user_id)),
                        backend_user_id,
                    );
                }
            }
        }
        labels
    }

    /// 目录的后端账号 ID：先查 `identity_scope_alias`，缺失时读 `.claimed_by_account`。
    pub(super) fn backend_user_id(&self, candidate: &CandidateRoot) -> Option<String> {
        self.backend_ids
            .get(&label_key(candidate))
            .cloned()
            .or_else(|| claimed_backend_user_id(&candidate.root.join(CLAIMED_BY_ACCOUNT)))
    }

    /// 最近一次登录该目录的登录名。
    pub(super) fn latest_username(&self, candidate: &CandidateRoot) -> Option<String> {
        self.usernames
            .get(&label_key(candidate))
            .and_then(|names| names.last().cloned())
    }
}

fn label_key(candidate: &CandidateRoot) -> (String, String) {
    (candidate.tenant_id.clone(), candidate.user_hash.clone())
}

fn claimed_backend_user_id(marker: &Path) -> Option<String> {
    let content = std::fs::read_to_string(marker).ok()?;
    content.lines().find_map(|line| {
        line.strip_prefix(CLAIMED_BACKEND_USER_ID_PREFIX)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    })
}
