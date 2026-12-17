//! 同站点多账号：按用户名选号（agent `login`）与按 `(域名, owner, 用户名)` 去重保存。
//!
//! - 用户名比较口径与 [`Vault::upsert`] 落库一致：只去首尾空白、区分大小写。
//! - 候选顺序沿用 [`domain::rank_matches`]：规范化后域名完全相同的优先，同站点的随后，
//!   各组内按更新时间倒序。
//! - 交给调用方的候选只有用户名，不带 id / 密码。
//! - 去重只作用于之后的写入；表里已有的重复行不迁移、不删除。

use super::{domain, BrowserCredentialSummary, CredentialSecret, StoreError, Vault};

/// [`Vault::pick_for_domain`] 的结果。
pub enum AccountPick {
    /// 选中的账号（已解密，只在 Rust 调用栈内短暂存在）。
    Secret(CredentialSecret),
    /// 没有候选，或指定的用户名不在候选里。
    Missing,
    /// 未指定用户名且候选去重后多于一个：去重后的用户名，顺序同候选排序。
    Choose(Vec<String>),
}

/// 候选里去重后的用户名（去首尾空白），保持候选顺序。
fn distinct_usernames(rows: &[BrowserCredentialSummary]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for row in rows {
        let name = row.username.trim();
        if !names.iter().any(|seen| seen == name) {
            names.push(name.to_string());
        }
    }
    names
}

impl Vault {
    /// 按域名（同站点规则见 [`domain`]）与可选用户名挑一个账号。
    ///
    /// - 给了用户名：在候选里精确匹配，同名多条时取排序第一的一条；匹配不上 → `Missing`；
    /// - 没给：候选去重后只有一个用户名时取排序第一的一条（与旧行为一致），
    ///   多于一个 → [`AccountPick::Choose`]，不解密任何条目。
    pub fn pick_for_domain(
        &self,
        domain: &str,
        owner: &str,
        username: Option<&str>,
    ) -> Result<AccountPick, StoreError> {
        let rows = self.find_for_domain(domain, owner)?;
        let chosen = match username.map(str::trim).filter(|name| !name.is_empty()) {
            Some(name) => rows.iter().find(|row| row.username.trim() == name),
            None => {
                let names = distinct_usernames(&rows);
                if names.len() > 1 {
                    return Ok(AccountPick::Choose(names));
                }
                rows.first()
            }
        };
        match chosen {
            Some(row) => self.secret(&row.id).map(AccountPick::Secret),
            None => Ok(AccountPick::Missing),
        }
    }

    /// 解密某域名下某 owner 排序第一的条目；没有则 `None`。运行时走 [`Self::pick_for_domain`]。
    #[cfg(test)]
    pub fn secret_for_domain(
        &self,
        domain: &str,
        owner: &str,
    ) -> Result<Option<CredentialSecret>, StoreError> {
        let Some(first) = self.find_for_domain(domain, owner)?.into_iter().next() else {
            return Ok(None);
        };
        self.secret(&first.id).map(Some)
    }

    /// [`Vault::upsert`] 要覆盖的行：显式给了 `id` 就用它；否则找同一
    /// `(规范化域名, owner, 去空白用户名)` 的已有行（有多条重复时取最近更新的一条），
    /// 找不到返回 `None` 表示新建。`domain` / `username` 须已按 upsert 口径规范化。
    pub(super) fn upsert_target(
        &self,
        id: Option<&str>,
        domain: &str,
        username: &str,
        owner: &str,
    ) -> Result<Option<String>, StoreError> {
        if let Some(explicit) = id.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(Some(explicit.to_string()));
        }
        let existing = self.list(owner)?.into_iter().find(|row| {
            row.username.trim() == username
                && domain::normalize_credential_domain(&row.domain) == domain
        });
        Ok(existing.map(|row| row.id))
    }
}

#[cfg(test)]
mod tests;
