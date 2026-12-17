//! 「密钥」页的两栏凭据编辑（§11.1.1）：一次保存多行（名称 + 类型 + 可选新值）与删除。
//!
//! - 只改值或类型：元数据进 `config_json`，值进钥匙串，启动指纹不变，只停进程；
//! - 新增 / 删除条目会增删配置里的环境变量或请求头引用，指纹随之变化，服务器回到「待信任」。

use super::client::launch::fingerprint_for;
use super::codes::{McpError, McpResult};
use super::config::client_cert_meta;
use super::config::credentials::{
    canonical_key, is_header_key, key_for_new, kind_fits, stored_value,
};
use super::config::secret_like::secret_slot;
use super::config::{store, validate_draft};
use super::constants_remote::HEADER_SECRET_NAMESPACE;
use super::constants_text::{SERVER_SECRET_REF_PREFIX, VAR_OPEN, VAR_SECRET_PREFIX};
use super::service::McpService;
use super::trust;
use super::types::{
    McpCredentialInput, McpCredentialKind, McpCredentialMeta, McpCredentialSource, McpSecretStatus,
    McpServerDraft,
};

/// 一次保存的计划：新配置 + 要写入钥匙串的 (键, 值) + 要删除的键。
#[derive(Debug)]
pub(super) struct CredentialPlan {
    pub draft: McpServerDraft,
    pub writes: Vec<(String, String)>,
    pub deletes: Vec<String>,
}

fn own_ref(server: &str, key: &str) -> String {
    format!("{VAR_OPEN}{VAR_SECRET_PREFIX}{SERVER_SECRET_REF_PREFIX}{server}/{key}}}")
}

/// 配置里补上引用：请求头按原名，环境变量按名（已有同名项不覆盖，保留用户原写法）。
fn add_reference(draft: &mut McpServerDraft, key: &str, name: &str) {
    let reference = own_ref(&draft.name, key);
    if is_header_key(key) {
        let exists = draft
            .headers
            .keys()
            .any(|h| h.trim().eq_ignore_ascii_case(name.trim()));
        if !exists {
            draft.headers.insert(name.trim().to_owned(), reference);
        }
    } else if !draft.env.keys().any(|env| secret_slot(env) == key) {
        draft.env.insert(name.trim().to_owned(), reference);
    }
}

/// 删除条目：去掉指向这个键的请求头 / 环境变量（只删值恰好是本服务器引用的项）。
fn remove_reference(draft: &mut McpServerDraft, key: &str) {
    let reference = own_ref(&draft.name, key);
    if let Some(lower) = key.strip_prefix(HEADER_SECRET_NAMESPACE) {
        draft.headers.retain(|name, value| {
            !(name.trim().eq_ignore_ascii_case(lower) && *value == reference)
        });
    } else {
        draft
            .env
            .retain(|name, value| !(secret_slot(name) == key && *value == reference));
    }
}

/// 来源：填了新值或新增的行算「手动填写」；只改类型时保留原来源，旧条目没有就是「未知」。
fn source_of(
    is_new: bool,
    has_value: bool,
    previous: Option<&McpCredentialMeta>,
) -> McpCredentialSource {
    if is_new || has_value {
        McpCredentialSource::Manual
    } else {
        previous.map_or(McpCredentialSource::Unknown, |meta| meta.source)
    }
}

/// 纯函数：把界面提交的行与删除列表落成计划。`now_ms` 写进元数据的更新时间。
/// `stored_is_bearer(key)`：钥匙串里已有的值是否带 `Bearer ` 前缀——不填新值就把类型改成
/// Bearer 时必须成立，否则请求头会缺前缀。
pub(super) fn plan(
    mut draft: McpServerDraft,
    rows: Vec<McpCredentialInput>,
    removed: &[String],
    now_ms: i64,
    stored_is_bearer: impl Fn(&str) -> bool,
) -> McpResult<CredentialPlan> {
    let mut writes = Vec::new();
    let mut deletes = Vec::new();
    for raw in removed {
        let key = canonical_key(raw).ok_or_else(|| McpError::config("invalid credential key"))?;
        if draft.client_cert.is_some() && client_cert_meta::fits(&key) {
            // 客户端证书不在钥匙串里：只清配置里的引用，不去删钥匙串。
            client_cert_meta::remove(&mut draft);
            continue;
        }
        remove_reference(&mut draft, &key);
        draft.credentials.remove(&key);
        deletes.push(key);
    }
    for row in rows {
        if row.kind == McpCredentialKind::ClientCert {
            client_cert_meta::apply_row(&mut draft, &row, now_ms)?;
            continue;
        }
        let key = match row.key.as_deref() {
            Some(key) => canonical_key(key),
            None => key_for_new(&draft.transport, row.kind, &row.name),
        }
        .ok_or_else(|| McpError::config("invalid credential name"))?;
        if !kind_fits(row.kind, &key) {
            return Err(McpError::config(format!(
                "credential `{key}` cannot use this type"
            )));
        }
        if row.key.is_none() {
            add_reference(&mut draft, &key, &row.name);
        }
        let value = row
            .value
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let previous = draft.credentials.get(&key).cloned();
        let was_bearer = previous
            .as_ref()
            .is_some_and(|meta| meta.kind == McpCredentialKind::Bearer);
        if row.kind == McpCredentialKind::Bearer
            && value.is_none()
            && row.key.is_some()
            && !was_bearer
            && !stored_is_bearer(&key)
        {
            return Err(McpError::config(
                "enter the token again when switching to the Bearer type",
            ));
        }
        let source = source_of(row.key.is_none(), value.is_some(), previous.as_ref());
        if let Some(value) = value {
            writes.push((key.clone(), stored_value(row.kind, value)));
        }
        let updated_at_ms = if value.is_some() {
            Some(now_ms)
        } else {
            previous.and_then(|meta| meta.updated_at_ms)
        };
        draft.credentials.insert(
            key,
            McpCredentialMeta {
                kind: row.kind,
                source,
                updated_at_ms,
            },
        );
    }
    // 同一次里删了又重新填的键不删（否则会删掉刚写进去的值）。
    deletes.retain(|key| !draft.credentials.contains_key(key));
    validate_draft(&draft)?;
    Ok(CredentialPlan {
        draft,
        writes,
        deletes,
    })
}

impl McpService {
    /// 两栏凭据保存：先写钥匙串，再落配置（元数据 / 引用），最后删被移除的键。
    pub async fn save_credentials(
        &self,
        server_id: String,
        rows: Vec<McpCredentialInput>,
        removed: Vec<String>,
    ) -> McpResult<Vec<McpSecretStatus>> {
        let (id, search) = (server_id.clone(), self.search_path());
        let (changed, statuses) = self
            .with_secrets(move |secrets, conn| {
                let record = store::require(conn, &id)?;
                let planned = plan(
                    record.draft.clone(),
                    rows,
                    &removed,
                    super::now_ms(),
                    |key| secrets.has_bearer_value(&id, key),
                )?;
                let fingerprint = fingerprint_for(&planned.draft, &search);
                let changed = record.launch_fingerprint.as_deref() != Some(fingerprint.as_str());
                // 先写值（长度等校验在这里），再落配置，最后删被移除的键。
                for (key, value) in &planned.writes {
                    secrets.set(&id, key, value)?;
                }
                store::update_config(
                    conn,
                    &id,
                    &planned.draft,
                    Some(&fingerprint),
                    super::now_ms(),
                )?;
                if changed {
                    trust::on_fingerprint_changed(conn, &id)?;
                }
                for key in &planned.deletes {
                    secrets.delete(&id, key)?;
                }
                let record = store::require(conn, &id)?;
                Ok((
                    changed,
                    super::service_view::secret_status(secrets, &record)?,
                ))
            })
            .await?;
        if changed {
            self.after_fingerprint_change(&server_id).await;
        } else {
            self.stop_with_reason(&server_id, false, "credentials updated")
                .await;
        }
        Ok(statuses)
    }
}

#[cfg(test)]
#[path = "service_credentials_tests.rs"]
mod tests;
