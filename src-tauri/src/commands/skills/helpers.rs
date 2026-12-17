//! `skill_sync_*` / `skill_marketplace_*` 共用的内部 helper：
//!
//! - [`backend_client`]：向宿主凭据 broker 取一份租约，构造带超时的
//!   `reqwest::Client` 与去掉尾斜杠的 base URL + bearer token。
//! - [`upsert_skill_from_remote`]：把后端 skill JSON 投影到 [`SkillRow`]
//!   + `upsert_skill`（SQLite `skill_registry`），所有字段默认值与拆分前
//!     完全一致。
//!
//! 两者签名保留 `Result<_, String>`——它们是**子模块内 helper**，不是 IPC
//! 边界；调用方（[`super::sync`] / [`super::marketplace`]）在命令体里用
//! [`super::types::sync_err`] / [`super::types::marketplace_err`] 把字符串
//! 错误转为 `SerializableError`。

use crate::commands::skills::db::{upsert_skill, SkillRow};
use crate::credentials::{password_change_report, password_change_required};
use crate::state::AppState;
use std::path::Path;

/// 宿主侧短 REST 调用要求的最小剩余 TTL：比发流入口给的余量小，这些请求不会像
/// 一条流那样跑几分钟。
const LEASE_MINIMUM_TTL_SECS: i64 = 30;

pub(super) async fn backend_client(
    state: &AppState,
) -> Result<(reqwest::Client, String, String), String> {
    let lease = state
        .credential_broker
        .ensure_lease(crate::credentials::LeaseRequest {
            minimum_ttl_secs: Some(LEASE_MINIMUM_TTL_SECS),
            ..Default::default()
        })
        .await
        .map_err(|error| {
            // 强制改密门禁（Q-91）打标记，`types::sync_err` / `marketplace_err` 据此保留统一 code。
            if password_change_report::is_lease_rejection(&error) {
                return password_change_required::tag_message(&error.to_string());
            }
            format!("未登录，无法连接后端: {error}")
        })?;
    let url = lease.backend_url.trim_end_matches('/').to_string();
    let token = lease.token;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok((client, url, token))
}

pub(super) fn upsert_skill_from_remote(
    data_dir: &Path,
    item: &serde_json::Value,
    now: i64,
    source: &str,
) -> Result<(), String> {
    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
    if name.is_empty() {
        return Ok(());
    }
    let uid = item.get("uid").and_then(|v| v.as_str()).unwrap_or("");
    let slug = item.get("slug").and_then(|v| v.as_str()).unwrap_or("");
    let desc = item
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let scope_type = item
        .get("scope_type")
        .and_then(|v| v.as_str())
        .unwrap_or("official");
    let scope_id = item.get("scope_id").and_then(|v| v.as_str()).unwrap_or("0");
    let owner_name = item
        .get("owner_name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let category = item
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("general");
    let tags = item
        .get("tags")
        .map(|v| v.to_string())
        .unwrap_or_else(|| "[]".to_string());
    let icon_url = item.get("icon_url").and_then(|v| v.as_str()).unwrap_or("");
    let latest_hash = item
        .get("latest_hash")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let synced_hash = item
        .get("synced_hash")
        .and_then(|v| v.as_str())
        .unwrap_or(latest_hash);
    let pinned_hash = item
        .get("pinned_hash")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let forked_from = item
        .get("forked_from")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let fork_depth = item.get("fork_depth").and_then(|v| v.as_i64()).unwrap_or(0);
    let visibility = item
        .get("visibility")
        .and_then(|v| v.as_str())
        .unwrap_or("public");
    let status = item
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    let package_url = item
        .get("package_url")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let enabled = item
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let source_path = item
        .get("source_path")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let version = item
        .get("version")
        .and_then(|v| v.as_str())
        .or_else(|| item.get("version_tag").and_then(|v| v.as_str()))
        .unwrap_or("");

    upsert_skill(
        data_dir,
        SkillRow {
            name: name.to_string(),
            description: desc.to_string(),
            version: version.to_string(),
            enabled,
            is_builtin: false,
            source_path: source_path.to_string(),
            installed_at: now,
            last_used_at: None,
            use_count: 0,
            uid: uid.to_string(),
            slug: slug.to_string(),
            scope_type: scope_type.to_string(),
            scope_id: scope_id.to_string(),
            owner_name: owner_name.to_string(),
            category: category.to_string(),
            tags,
            icon_url: icon_url.to_string(),
            latest_hash: latest_hash.to_string(),
            synced_hash: synced_hash.to_string(),
            pinned_hash: pinned_hash.to_string(),
            forked_from: forked_from.to_string(),
            fork_depth,
            visibility: visibility.to_string(),
            status: status.to_string(),
            package_url: package_url.to_string(),
            source: source.to_string(),
            last_synced_at: Some(now),
            ..Default::default()
        },
    )
    .map(|_| ())
}
