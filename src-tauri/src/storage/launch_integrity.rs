//! Lightweight pre/post-update integrity gate.
//!
//! Preflight probes persisted format versions read-only before normal stores are opened. After a
//! successful initialization, a machine-level baseline records the app version and workspace
//! integrity counters so the first launch after an update can detect newly introduced orphans.

use super::format_version::{probe_persisted_formats, PersistFormatProbe};
use super::json_store;
use super::workspace_reconcile::workspace_integrity_report;
use crate::state::AccountScopeSnapshot;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;

pub const BASELINE_FILE: &str = "launch-integrity-v1.json";
pub const BASELINE_READER_MIN_VERSION: u32 = 1;
pub const BASELINE_WRITER_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchIntegrityReport {
    pub format_probes: Vec<PersistFormatProbe>,
    pub previous_app_version: Option<String>,
    pub current_app_version: String,
    pub orphan_thread_count: u64,
    pub newly_orphaned_thread_count: u64,
    pub unacknowledged_new_orphan_count: u64,
    pub workspace_thread_mismatch_count: u64,
    pub dangling_output_count: u64,
    pub dangling_member_count: u64,
}

/// 当前账号最近一次成功启动记录的完整性状态；供设置页展示更新后新增孤儿告警。
#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchIntegrityStatus {
    pub app_version: String,
    pub orphan_thread_count: u64,
    pub unacknowledged_new_orphan_count: u64,
    pub workspace_thread_mismatch_count: u64,
    pub dangling_output_count: u64,
    pub dangling_member_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ScopeBaseline {
    app_version: String,
    orphan_thread_count: u64,
    workspace_thread_mismatch_count: u64,
    dangling_output_count: u64,
    dangling_member_count: u64,
    /// 跨版本新增、尚未由用户确认的孤儿数；同版本重启不会清零，避免告警只出现一次。
    #[serde(default)]
    unacknowledged_new_orphan_count: u64,
}

impl ScopeBaseline {
    fn status(&self) -> LaunchIntegrityStatus {
        LaunchIntegrityStatus {
            app_version: self.app_version.clone(),
            orphan_thread_count: self.orphan_thread_count,
            unacknowledged_new_orphan_count: self.unacknowledged_new_orphan_count,
            workspace_thread_mismatch_count: self.workspace_thread_mismatch_count,
            dangling_output_count: self.dangling_output_count,
            dangling_member_count: self.dangling_member_count,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BaselineFile {
    reader_min_version: u32,
    writer_version: u32,
    updated_at: String,
    scopes: BTreeMap<String, ScopeBaseline>,
}

impl Default for BaselineFile {
    fn default() -> Self {
        Self {
            reader_min_version: BASELINE_READER_MIN_VERSION,
            writer_version: BASELINE_WRITER_VERSION,
            updated_at: chrono::Utc::now().to_rfc3339(),
            scopes: BTreeMap::new(),
        }
    }
}

fn scope_baseline_key(scope: &AccountScopeSnapshot) -> String {
    format!(
        "{:x}",
        Sha256::digest(
            format!(
                "{}\0{}",
                scope.auth_tenant_id.as_str(),
                scope.principal_key.as_str()
            )
            .as_bytes()
        )
    )
}

fn read_baseline(path: &Path) -> Result<BaselineFile, String> {
    if !path.exists() {
        return Ok(BaselineFile::default());
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|error| format!("STORAGE_INTEGRITY_BASELINE_UNREADABLE: {error}"))?;
    let baseline: BaselineFile = serde_json::from_str(&raw)
        .map_err(|error| format!("STORAGE_INTEGRITY_BASELINE_UNREADABLE: {error}"))?;
    if baseline.writer_version > BASELINE_WRITER_VERSION {
        return Err(format!(
            "STORAGE_FORMAT_TOO_NEW: domain=machine.launch_integrity_baseline observed={} writer_version={}",
            baseline.writer_version, BASELINE_WRITER_VERSION
        ));
    }
    if baseline.writer_version < BASELINE_READER_MIN_VERSION {
        return Err(format!(
            "STORAGE_FORMAT_TOO_OLD: domain=machine.launch_integrity_baseline observed={} reader_min_version={}",
            baseline.writer_version, BASELINE_READER_MIN_VERSION
        ));
    }
    Ok(baseline)
}

fn new_orphan_count(previous: Option<&ScopeBaseline>, current: u64, app_version: &str) -> u64 {
    previous
        .filter(|baseline| baseline.app_version != app_version)
        .map(|baseline| current.saturating_sub(baseline.orphan_thread_count))
        .unwrap_or(0)
}

pub fn preflight(config_dir: &Path, user_root: &Path) -> Result<Vec<PersistFormatProbe>, String> {
    probe_persisted_formats(config_dir, user_root)
}

pub fn record_successful_launch(
    config_dir: &Path,
    scope: &AccountScopeSnapshot,
    format_probes: Vec<PersistFormatProbe>,
    app_version: &str,
) -> Result<LaunchIntegrityReport, String> {
    let integrity = workspace_integrity_report(&scope.user_root)
        .map_err(|error| format!("STORAGE_INTEGRITY_CHECK_FAILED: {error}"))?;
    let baseline_path = config_dir.join(BASELINE_FILE);
    let mut baseline = read_baseline(&baseline_path)?;
    let key = scope_baseline_key(scope);
    let previous = baseline.scopes.get(&key).cloned();
    let orphan_thread_count = integrity.orphan_threads.len() as u64;
    let newly_orphaned_thread_count =
        new_orphan_count(previous.as_ref(), orphan_thread_count, app_version);
    let unacknowledged_new_orphan_count = pending_orphan_count(
        previous.as_ref(),
        newly_orphaned_thread_count,
        orphan_thread_count,
    );
    let previous_app_version = previous.as_ref().map(|item| item.app_version.clone());

    baseline.scopes.insert(
        key,
        ScopeBaseline {
            app_version: app_version.to_owned(),
            orphan_thread_count,
            workspace_thread_mismatch_count: integrity.workspace_thread_mismatch_count,
            dangling_output_count: integrity.dangling_output_count,
            dangling_member_count: integrity.dangling_member_count,
            unacknowledged_new_orphan_count,
        },
    );
    baseline.reader_min_version = BASELINE_READER_MIN_VERSION;
    baseline.writer_version = BASELINE_WRITER_VERSION;
    baseline.updated_at = chrono::Utc::now().to_rfc3339();
    json_store::write_json_pretty(&baseline_path, &baseline)
        .map_err(|error| format!("STORAGE_INTEGRITY_BASELINE_WRITE_FAILED: {error}"))?;

    if newly_orphaned_thread_count > 0 {
        tracing::warn!(
            code = "UPDATE_INTEGRITY_NEW_ORPHANS",
            previous_app_version = previous_app_version.as_deref().unwrap_or("unknown"),
            current_app_version = app_version,
            newly_orphaned_thread_count,
            "post-update integrity check found newly orphaned threads"
        );
    }

    Ok(LaunchIntegrityReport {
        format_probes,
        previous_app_version,
        current_app_version: app_version.to_owned(),
        orphan_thread_count,
        newly_orphaned_thread_count,
        unacknowledged_new_orphan_count,
        workspace_thread_mismatch_count: integrity.workspace_thread_mismatch_count,
        dangling_output_count: integrity.dangling_output_count,
        dangling_member_count: integrity.dangling_member_count,
    })
}

/// 未确认告警累计，但不超过当前仍存在的孤儿数（孤儿被恢复后告警随之收敛）。
fn pending_orphan_count(previous: Option<&ScopeBaseline>, newly: u64, current: u64) -> u64 {
    previous
        .map(|baseline| baseline.unacknowledged_new_orphan_count)
        .unwrap_or(0)
        .saturating_add(newly)
        .min(current)
}

pub fn read_status(
    config_dir: &Path,
    scope: &AccountScopeSnapshot,
) -> Result<Option<LaunchIntegrityStatus>, String> {
    let baseline = read_baseline(&config_dir.join(BASELINE_FILE))?;
    Ok(baseline
        .scopes
        .get(&scope_baseline_key(scope))
        .map(ScopeBaseline::status))
}

pub fn acknowledge_new_orphans(
    config_dir: &Path,
    scope: &AccountScopeSnapshot,
) -> Result<Option<LaunchIntegrityStatus>, String> {
    let baseline_path = config_dir.join(BASELINE_FILE);
    let mut baseline = read_baseline(&baseline_path)?;
    let Some(entry) = baseline.scopes.get_mut(&scope_baseline_key(scope)) else {
        return Ok(None);
    };
    entry.unacknowledged_new_orphan_count = 0;
    let status = entry.status();
    baseline.updated_at = chrono::Utc::now().to_rfc3339();
    json_store::write_json_pretty(&baseline_path, &baseline)
        .map_err(|error| format!("STORAGE_INTEGRITY_BASELINE_WRITE_FAILED: {error}"))?;
    Ok(Some(status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orphan_delta_is_only_reported_across_app_versions() {
        let baseline = ScopeBaseline {
            app_version: "0.4.0".into(),
            orphan_thread_count: 2,
            ..ScopeBaseline::default()
        };
        assert_eq!(new_orphan_count(Some(&baseline), 5, "0.5.0"), 3);
        assert_eq!(new_orphan_count(Some(&baseline), 5, "0.4.0"), 0);
        assert_eq!(new_orphan_count(Some(&baseline), 1, "0.5.0"), 0);
    }

    #[test]
    fn unacknowledged_orphans_survive_same_version_restart_until_resolved() {
        let after_update = ScopeBaseline {
            app_version: "0.5.0".into(),
            orphan_thread_count: 5,
            unacknowledged_new_orphan_count: 3,
            ..ScopeBaseline::default()
        };
        let newly = new_orphan_count(Some(&after_update), 5, "0.5.0");
        assert_eq!(newly, 0);
        assert_eq!(pending_orphan_count(Some(&after_update), newly, 5), 3);
        assert_eq!(pending_orphan_count(Some(&after_update), 0, 1), 1);
        assert_eq!(pending_orphan_count(None, 2, 2), 2);
    }

    #[test]
    fn acknowledge_clears_only_the_current_scope_alert() {
        let dir = tempfile::tempdir().unwrap();
        let scope = |principal: &str| AccountScopeSnapshot {
            auth_tenant_id: "tenant".into(),
            tenant_id: "tenant".into(),
            principal_key: principal.into(),
            storage_tenant_key: "tenant".into(),
            storage_user_key: principal.into(),
            hash_version: 2,
            user_id: principal.into(),
            user_hash: principal.into(),
            user_root: dir.path().join(principal),
        };
        let (a, b) = (scope("p2_a"), scope("p2_b"));
        let mut baseline = BaselineFile::default();
        for item in [&a, &b] {
            baseline.scopes.insert(
                scope_baseline_key(item),
                ScopeBaseline {
                    app_version: "0.5.0".into(),
                    orphan_thread_count: 2,
                    unacknowledged_new_orphan_count: 2,
                    ..ScopeBaseline::default()
                },
            );
        }
        json_store::write_json_pretty(&dir.path().join(BASELINE_FILE), &baseline).unwrap();

        let cleared = acknowledge_new_orphans(dir.path(), &a).unwrap().unwrap();

        assert_eq!(cleared.unacknowledged_new_orphan_count, 0);
        assert_eq!(
            read_status(dir.path(), &b)
                .unwrap()
                .unwrap()
                .unacknowledged_new_orphan_count,
            2
        );
    }

    #[test]
    fn newer_baseline_format_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(BASELINE_FILE);
        std::fs::write(
            &path,
            r#"{"reader_min_version":1,"writer_version":99,"updated_at":"","scopes":{}}"#,
        )
        .unwrap();

        let error = read_baseline(&path).unwrap_err();

        assert!(error.contains("STORAGE_FORMAT_TOO_NEW"));
    }
}
