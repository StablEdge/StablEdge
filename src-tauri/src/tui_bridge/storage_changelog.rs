//! `changelog.list` / `changelog.get`：打包随附的逐版本更新说明（N21），读取主体是 `commands::changelog_core`
//! （图形版「更新说明」同一份）。排序在这里做：按语义化版本从新到旧，解析不了的排在最后（按字符串从大到小）。

use std::cmp::Ordering;

use serde_json::{json, Value};

use super::host_ctx;
use super::names::{codes, params};
use super::service_error;
use super::text_keys;
use crate::commands::changelog_core::{self, ChangelogEntry};
use crate::tui_bridge::protocol::{optional_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

/// 宿主自己的版本号（`changelog.list` 的 `current`）。
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const FIELD_VERSION: &str = "version";

/// 新的在前：都能按语义化版本解析就按版本比，否则能解析的在前，都解析不了按字符串倒序。
pub(super) fn newest_first(a: &str, b: &str) -> Ordering {
    match (semver::Version::parse(a), semver::Version::parse(b)) {
        (Ok(a), Ok(b)) => b.cmp(&a),
        (Ok(_), Err(_)) => Ordering::Less,
        (Err(_), Ok(_)) => Ordering::Greater,
        (Err(_), Err(_)) => b.cmp(a),
    }
}

/// 全部公告，新的在前。
fn sorted_entries() -> Result<Vec<ChangelogEntry>, BridgeError> {
    let ctx = host_ctx()?;
    let mut entries = changelog_core::list(ctx).map_err(service_error)?;
    entries.sort_by(|a, b| newest_first(&a.version, &b.version));
    Ok(entries)
}

/// 从排好序的公告里挑一条：给了版本就找那一条，没给取第一条（最新）。
pub(super) fn pick(entries: Vec<ChangelogEntry>, version: Option<&str>) -> Option<ChangelogEntry> {
    match version {
        Some(version) => entries.into_iter().find(|entry| entry.version == version),
        None => entries.into_iter().next(),
    }
}

pub(super) fn list() -> BridgeResult {
    let items: Vec<Value> = sorted_entries()?
        .into_iter()
        .map(|entry| json!({ "version": entry.version, "updated_at": entry.updated_at }))
        .collect();
    Ok(json!({ "current": CURRENT_VERSION, "items": items }))
}

pub(super) fn get(params: &Value) -> BridgeResult {
    let version = optional_str(params, params::VERSION);
    let entry = pick(sorted_entries()?, version).ok_or_else(|| {
        let asked = version.unwrap_or_default();
        localized(
            codes::CHANGELOG_NOT_FOUND,
            text_keys::CHANGELOG_NOT_FOUND,
            &[(FIELD_VERSION, asked)],
        )
        .with_field(FIELD_VERSION, asked)
    })?;
    Ok(json!({
        "version": entry.version,
        "updated_at": entry.updated_at,
        "body": entry.body,
    }))
}
