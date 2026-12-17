use std::path::Path;

use rusqlite::params;
use semver::{Version, VersionReq};
use serde_json::Value;

use crate::storage::db::user_schema::open_user_db;

#[derive(Debug, Clone)]
struct ServiceRequirement {
    service_id: String,
    version: VersionReq,
    worker_id: String,
    required: bool,
}

pub fn resolve_manifest_services(
    user_root: &Path,
    manifest: &Value,
) -> Result<Vec<String>, String> {
    if manifest.get("schema_version").and_then(Value::as_u64) != Some(3) {
        return Ok(Vec::new());
    }
    let plugin_id = text(manifest, "plugin_id")?;
    let plugin_version = text(manifest, "version")?;
    let workers: Vec<&str> = manifest
        .get("workers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|worker| worker.get("id").and_then(Value::as_str))
        .collect();
    let requirements = parse_requirements(manifest)?;
    let mut conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let tx = conn.transaction().map_err(|error| error.to_string())?;
    tx.execute(
        "DELETE FROM plugin_worker_resolution WHERE plugin_id=?1 AND plugin_version=?2",
        params![plugin_id, plugin_version],
    )
    .map_err(|error| error.to_string())?;
    let mut blockers = Vec::new();
    for worker_id in workers {
        for requirement in &requirements {
            if requirement.worker_id != worker_id {
                continue;
            }
            let resolved = resolve_one(&tx, requirement)?;
            let (version, status) = match resolved {
                Some(version) => (Some(version.to_string()), "resolved"),
                None if requirement.required => {
                    blockers.push(format!(
                        "{}:{}",
                        requirement.service_id, requirement.version
                    ));
                    (None, "missing")
                }
                None => (None, "optional_missing"),
            };
            tx.execute(
                "INSERT INTO plugin_worker_resolution (
                    plugin_id, plugin_version, worker_id, service_id,
                    service_version, required, status, resolved_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    plugin_id,
                    plugin_version,
                    worker_id,
                    requirement.service_id,
                    version,
                    i64::from(requirement.required),
                    status,
                    chrono::Utc::now().timestamp_millis(),
                ],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    blockers.sort();
    blockers.dedup();
    Ok(blockers)
}

/// 启用插件前的依赖判定。必需服务要么没装 / 版本不满足（解析表里不是 `resolved`），要么装了
/// 但同一主版本没有 `enabled` 的行——后者以前不拦，插件启用成功，调用时才报
/// `GLOBAL_WORKER_DEPENDENCY_MISSING`。判定与调用时的 `GlobalWorkerManager::resolve` 同口径
/// （同 `service_id`、同 `api_major`、`status='enabled'`）。错误文本写明是哪几个服务，原样作为
/// `PLUGIN_DEPENDENCY_BLOCKED` 的 message 给到界面。
pub fn required_services_ready(
    user_root: &Path,
    plugin_id: &str,
    plugin_version: &str,
) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT service_id, service_version, status FROM plugin_worker_resolution
             WHERE plugin_id=?1 AND plugin_version=?2 AND required=1",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map(params![plugin_id, plugin_version], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let mut missing = std::collections::BTreeSet::new();
    let mut not_enabled = std::collections::BTreeSet::new();
    for (service_id, version, status) in rows {
        match version.filter(|_| status == RESOLUTION_RESOLVED) {
            Some(version) if service_enabled(&conn, &service_id, &version)? => {}
            Some(version) => {
                not_enabled.insert(format!("{service_id} {version}"));
            }
            None => {
                missing.insert(service_id);
            }
        }
    }
    dependency_blocked_message(&missing, &not_enabled).map_or(Ok(()), Err)
}

const RESOLUTION_RESOLVED: &str = "resolved";
const LIST_SEPARATOR: &str = "、";
const PART_SEPARATOR: &str = "；";

/// 同主版本里有没有启用着的服务行；版本号解析不了按「没有」处理。
fn service_enabled(
    conn: &rusqlite::Connection,
    service_id: &str,
    version: &str,
) -> Result<bool, String> {
    let Some(api_major) = Version::parse(version)
        .ok()
        .and_then(|parsed| u32::try_from(parsed.major).ok())
    else {
        return Ok(false);
    };
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM global_worker_service
            WHERE service_id=?1 AND api_major=?2 AND status='enabled'
         )",
        params![service_id, api_major],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn dependency_blocked_message(
    missing: &std::collections::BTreeSet<String>,
    not_enabled: &std::collections::BTreeSet<String>,
) -> Option<String> {
    let mut parts = Vec::new();
    if !missing.is_empty() {
        let names = missing.iter().cloned().collect::<Vec<_>>();
        parts.push(format!(
            "必需服务未安装或版本不满足：{}",
            names.join(LIST_SEPARATOR)
        ));
    }
    if !not_enabled.is_empty() {
        let names = not_enabled.iter().cloned().collect::<Vec<_>>();
        parts.push(format!(
            "必需服务已安装但未启用：{}，请先启用该服务",
            names.join(LIST_SEPARATOR)
        ));
    }
    (!parts.is_empty()).then(|| parts.join(PART_SEPARATOR))
}

/// 卸载：彻底撤销该插件的全部授权。停用时被暂停的行（`granted=1` 且已有 `revoked_at`，见
/// [`super::grant_suspension`]）也要一起作废成 `granted=0`，否则重装后启用会把旧授权恢复回来。
pub fn revoke_plugin_grants(user_root: &Path, plugin_id: &str) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE plugin_worker_grant
         SET granted=0, revoked_at=COALESCE(revoked_at, ?2)
         WHERE plugin_id=?1 AND (granted=1 OR revoked_at IS NULL)",
        params![plugin_id, now],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn parse_requirements(manifest: &Value) -> Result<Vec<ServiceRequirement>, String> {
    manifest
        .get("required_services")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|service| {
            let service_id = text(service, "service_id")?.to_owned();
            let raw = service
                .get("version")
                .or_else(|| service.get("version_requirement"))
                .and_then(Value::as_str)
                .ok_or_else(|| "PLUGIN_WORKER_SERVICE_VERSION_INVALID".to_owned())?;
            let version = VersionReq::parse(raw)
                .map_err(|_| "PLUGIN_WORKER_SERVICE_VERSION_INVALID".to_owned())?;
            let required = !service
                .get("optional")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Ok(ServiceRequirement {
                service_id,
                version,
                worker_id: text(service, "worker")?.to_owned(),
                required,
            })
        })
        .collect()
}

fn resolve_one(
    conn: &rusqlite::Connection,
    requirement: &ServiceRequirement,
) -> Result<Option<Version>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT version FROM global_worker_service
             WHERE service_id=?1 AND status IN ('enabled','installed_disabled')",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([&requirement.service_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let mut versions = rows
        .filter_map(Result::ok)
        .filter_map(|raw| Version::parse(&raw).ok())
        .filter(|version| requirement.version.matches(version))
        .collect::<Vec<_>>();
    versions.sort();
    Ok(versions.pop())
}

fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("PLUGIN_WORKER_MANIFEST_FIELD_INVALID:{key}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_highest_compatible_service_version() {
        let root = tempdir().unwrap();
        let conn = open_user_db(root.path()).unwrap();
        for version in ["1.2.0", "1.5.0", "2.0.0"] {
            conn.execute(
                "INSERT INTO global_worker_service (
                    service_id, version, api_major, status, package_path,
                    manifest_json, installed_at, updated_at
                 ) VALUES ('example.ocr', ?1, ?2, 'installed_disabled', '', '{}', 1, 1)",
                params![version, Version::parse(version).unwrap().major as u32],
            )
            .unwrap();
        }
        let manifest = serde_json::json!({
            "schema_version": 3,
            "plugin_id": "example.plugin",
            "version": "1.0.0",
            "workers": [{"id": "default"}],
            "required_services": [{
                "service_id": "example.ocr",
                "version": "^1.0",
                "worker": "default",
                "optional": false
            }]
        });
        assert!(resolve_manifest_services(root.path(), &manifest)
            .unwrap()
            .is_empty());
        let resolved: String = conn
            .query_row(
                "SELECT service_version FROM plugin_worker_resolution
                 WHERE plugin_id='example.plugin'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(resolved, "1.5.0");
    }
}

#[cfg(test)]
#[path = "resolver_ready_tests.rs"]
mod ready_tests;
