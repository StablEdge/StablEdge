//! Version contract and read-only compatibility probes for persisted SQLite formats.
//!
//! `reader_min_version` is the oldest on-disk schema this binary can migrate/read.
//! `writer_version` is the newest schema this binary writes. A database newer than
//! `writer_version` is an unsafe downgrade and must be rejected before normal startup.
//! The only write a probe may make is SQLite's own hot-journal rollback (`roll_back_hot_journal`).

#[cfg(test)]
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormatRoot {
    Config,
    User,
}

#[derive(Debug, Clone, Copy)]
pub struct PersistFormatSpec {
    pub domain_id: &'static str,
    pub root: FormatRoot,
    pub relative_path: &'static str,
    pub reader_min_version: u32,
    pub writer_version: u32,
}

#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistFormatProbe {
    pub domain_id: String,
    pub reader_min_version: u32,
    pub writer_version: u32,
    pub observed_version: Option<u32>,
    pub status: String,
}

pub static PERSIST_FORMATS: &[PersistFormatSpec] = &[
    PersistFormatSpec {
        domain_id: "machine.system_db",
        root: FormatRoot::Config,
        relative_path: crate::storage::db::SYSTEM_DB_FILE,
        reader_min_version: 0,
        writer_version: crate::storage::db::system_schema::SYSTEM_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.primary_db",
        root: FormatRoot::User,
        relative_path: crate::storage::db::USER_DB_FILE,
        reader_min_version: 0,
        writer_version: crate::storage::db::user_schema::USER_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.ui_prefs_db",
        root: FormatRoot::User,
        relative_path: "ui_prefs.db",
        reader_min_version: 0,
        writer_version: crate::commands::ui_preferences::CURRENT_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.focus_db",
        root: FormatRoot::User,
        relative_path: crate::focus::store::FOCUS_DB_FILE,
        reader_min_version: 0,
        writer_version: crate::focus::store::FOCUS_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.team_db",
        root: FormatRoot::User,
        relative_path: crate::team::constants::TEAM_DB_FILE,
        reader_min_version: 0,
        writer_version: crate::team::constants::TEAM_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.issues_db",
        root: FormatRoot::User,
        relative_path: crate::issues::constants::ISSUES_DB_FILE,
        reader_min_version: 0,
        writer_version: crate::issues::constants::ISSUES_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.tap_db",
        root: FormatRoot::User,
        relative_path: "tap.db",
        reader_min_version: 0,
        writer_version: crate::commands::tap_data::CURRENT_TAP_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.browser_history_db",
        root: FormatRoot::User,
        relative_path: "browser_history.db",
        reader_min_version: 0,
        writer_version: crate::commands::tap_data::CURRENT_BROWSER_HISTORY_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.browser_stats_db",
        root: FormatRoot::User,
        relative_path: "browser_stats.db",
        reader_min_version: 0,
        writer_version: crate::commands::tap_data::CURRENT_BROWSER_STATS_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.browser_credentials_db",
        root: FormatRoot::User,
        relative_path: "browser_credentials.db",
        reader_min_version: 0,
        writer_version: crate::commands::browser_credential::store::CURRENT_SCHEMA_VERSION,
    },
    PersistFormatSpec {
        domain_id: "user.llm_usage_db",
        root: FormatRoot::User,
        relative_path: "llm_usage.db",
        reader_min_version: 0,
        writer_version: 1,
    },
    PersistFormatSpec {
        domain_id: "user.harness_state_db",
        root: FormatRoot::User,
        relative_path: "harness_state.db",
        reader_min_version: 0,
        writer_version: 1,
    },
    PersistFormatSpec {
        domain_id: "user.sidecar_llm_audit",
        root: FormatRoot::User,
        relative_path: "cache/llm_payload_audit/llm_audit.db",
        reader_min_version: 0,
        writer_version: 1,
    },
];

fn path_for(spec: &PersistFormatSpec, config_dir: &Path, user_root: &Path) -> PathBuf {
    match spec.root {
        FormatRoot::Config => config_dir.join(spec.relative_path),
        FormatRoot::User => user_root.join(spec.relative_path),
    }
}

/// 与安装器外壳共用同一读法，保证「安装器认为能打开」与「宿主实际放行」一致。
use stabledge_storage_locator::read_schema_version;

mod sqlite_probe;
use sqlite_probe::{open_read_only, read_only_quick_check, roll_back_hot_journal};

pub fn probe_persisted_formats(
    config_dir: &Path,
    user_root: &Path,
) -> Result<Vec<PersistFormatProbe>, String> {
    let mut probes = Vec::with_capacity(PERSIST_FORMATS.len());
    for spec in PERSIST_FORMATS {
        let path = path_for(spec, config_dir, user_root);
        if !path.exists() {
            probes.push(PersistFormatProbe {
                domain_id: spec.domain_id.to_owned(),
                reader_min_version: spec.reader_min_version,
                writer_version: spec.writer_version,
                observed_version: None,
                status: "missing".to_owned(),
            });
            continue;
        }
        roll_back_hot_journal(&path, spec.domain_id).map_err(|error| {
            format!(
                "STORAGE_SCHEMA_UNREADABLE: domain={} hot journal rollback failed: {error}",
                spec.domain_id
            )
        })?;
        let conn = open_read_only(&path).map_err(|error| {
            format!(
                "STORAGE_SCHEMA_UNREADABLE: domain={} open failed: {error}",
                spec.domain_id
            )
        })?;
        read_only_quick_check(&conn).map_err(|error| {
            format!(
                "STORAGE_SCHEMA_UNREADABLE: domain={} {error}",
                spec.domain_id
            )
        })?;
        let observed = read_schema_version(&conn).map_err(|error| {
            format!(
                "STORAGE_SCHEMA_UNREADABLE: domain={} {error}",
                spec.domain_id
            )
        })?;
        if observed > spec.writer_version {
            return Err(format!(
                "STORAGE_SCHEMA_TOO_NEW: domain={} observed={} writer_version={}",
                spec.domain_id, observed, spec.writer_version
            ));
        }
        if observed < spec.reader_min_version {
            return Err(format!(
                "STORAGE_SCHEMA_TOO_OLD: domain={} observed={} reader_min_version={}",
                spec.domain_id, observed, spec.reader_min_version
            ));
        }
        probes.push(PersistFormatProbe {
            domain_id: spec.domain_id.to_owned(),
            reader_min_version: spec.reader_min_version,
            writer_version: spec.writer_version,
            observed_version: Some(observed),
            status: "supported".to_owned(),
        });
    }
    Ok(probes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use tempfile::tempdir;

    fn write_version(path: &Path, version: u32) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES ('schema_version', ?1)",
            params![version.to_string()],
        )
        .unwrap();
    }

    #[test]
    fn future_independent_database_is_rejected_without_mutation() {
        let root = tempdir().unwrap();
        let path = root.path().join("ui_prefs.db");
        write_version(
            &path,
            crate::commands::ui_preferences::CURRENT_SCHEMA_VERSION + 1,
        );
        let before = std::fs::read(&path).unwrap();

        let error = probe_persisted_formats(root.path(), root.path()).unwrap_err();

        assert!(error.contains("STORAGE_SCHEMA_TOO_NEW"));
        assert!(error.contains("user.ui_prefs_db"));
        assert_eq!(std::fs::read(path).unwrap(), before);
    }

    #[test]
    fn probe_rolls_back_a_transaction_interrupted_by_a_killed_process() {
        let live = tempdir().unwrap();
        let crashed = tempdir().unwrap();
        let db_file = crate::storage::db::USER_DB_FILE;
        let journal_file = format!("{db_file}-journal");
        let live_path = live.path().join(db_file);
        write_version(&live_path, 1);
        // synchronous=OFF writes the journal header up front, so the snapshot holds a hot journal.
        let writer = Connection::open(&live_path).unwrap();
        writer
            .execute_batch(
                "PRAGMA synchronous = OFF;
                 BEGIN;
                 UPDATE app_meta SET value = 'interrupted' WHERE key = 'schema_version';",
            )
            .unwrap();
        let crashed_path = crashed.path().join(db_file);
        std::fs::copy(&live_path, &crashed_path).unwrap();
        std::fs::copy(
            live.path().join(&journal_file),
            crashed.path().join(&journal_file),
        )
        .unwrap();
        drop(writer);

        let read_only_error = open_read_only(&crashed_path)
            .unwrap()
            .query_row("SELECT count(*) FROM sqlite_schema", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_err();
        assert!(matches!(
            read_only_error,
            rusqlite::Error::SqliteFailure(error, _)
                if error.extended_code == rusqlite::ffi::SQLITE_READONLY_ROLLBACK
        ));

        let probes = probe_persisted_formats(crashed.path(), crashed.path()).unwrap();

        let primary = probes
            .iter()
            .find(|probe| probe.domain_id == "user.primary_db")
            .unwrap();
        assert_eq!(primary.observed_version, Some(1));
        assert!(!crashed.path().join(&journal_file).exists());
    }

    #[test]
    fn every_registered_sqlite_domain_has_a_format_contract() {
        let ids = PERSIST_FORMATS
            .iter()
            .map(|spec| spec.domain_id)
            .collect::<std::collections::HashSet<_>>();
        for domain in crate::storage::domains::STORAGE_DOMAINS
            .iter()
            .filter(|domain| {
                domain.adapter == crate::storage::domains::AdapterKind::Sqlite
                    && domain.lifecycle == crate::storage::domains::Lifecycle::Active
            })
        {
            assert!(
                ids.contains(domain.id),
                "missing reader/writer version contract for {}",
                domain.id
            );
        }
    }

    #[test]
    fn readonly_probe_handles_fts5_without_mutating_the_database() {
        let root = tempdir().unwrap();
        let path = root.path().join(crate::storage::db::USER_DB_FILE);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
                 INSERT INTO app_meta (key, value) VALUES ('schema_version', '1');
                 CREATE VIRTUAL TABLE memory_entry_fts USING fts5(content);
                 INSERT INTO memory_entry_fts(content) VALUES ('scope isolation');",
            )
            .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .unwrap();

        read_only_quick_check(&conn).unwrap();

        drop(conn);
        assert_eq!(std::fs::read(path).unwrap(), before);
    }
}
