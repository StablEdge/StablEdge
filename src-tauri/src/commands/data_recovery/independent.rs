//! `user.db` 之外的独立 SQLite 库（UI 偏好、tap / 浏览器历史、LLM 用量、浏览器凭据等）
//! 按白名单表做恢复合并，并把计数汇总进对话域。

use super::*;

/// SQLite 的伴随文件后缀（WAL 模式的库，如 `user.db`、`issues.db`）。
const SQLITE_SIDECAR_SUFFIXES: &[&str] = &["-wal", "-shm"];

/// 目标库文件不在时，残留的 `-wal` / `-shm` 属于已经不在的旧库：放新库前先删掉，
/// 否则 SQLite 开库时会把旧 WAL 里的页重放到新库上。删不掉就不放。
fn remove_stale_sidecars(target_path: &std::path::Path) -> Result<(), String> {
    for suffix in SQLITE_SIDECAR_SUFFIXES {
        let mut name = target_path.as_os_str().to_owned();
        name.push(suffix);
        match std::fs::remove_file(PathBuf::from(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("remove stale SQLite {suffix} file: {error}")),
        }
    }
    Ok(())
}

fn add_independent_counter(
    target: &mut RecoveryMergeCounter,
    source: session::RecoveryDomainCounter,
) {
    target.imported = target
        .imported
        .saturating_add(source.imported.try_into().unwrap_or(u32::MAX));
    target.updated = target
        .updated
        .saturating_add(source.updated.try_into().unwrap_or(u32::MAX));
    target.skipped = target
        .skipped
        .saturating_add(source.skipped.try_into().unwrap_or(u32::MAX));
    target.conflicted = target
        .conflicted
        .saturating_add(source.conflicted.try_into().unwrap_or(u32::MAX));
    target.failed = target
        .failed
        .saturating_add(source.failed.try_into().unwrap_or(u32::MAX));
}

/// 打开没有专用开库函数的目标库，并设统一的 `busy_timeout`：应用在跑时这些库仍可能被
/// 其他连接写着，不设就会在合并时立刻报 `database is locked`。
fn open_target(
    target_path: &std::path::Path,
    file_name: &str,
) -> Result<rusqlite::Connection, SerializableError> {
    let open_failed = |error: rusqlite::Error| {
        SerializableError::new(
            codes::TARGET_DB_FAILED,
            format!("open target {file_name}: {error}"),
        )
    };
    let conn = rusqlite::Connection::open(target_path).map_err(open_failed)?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(open_failed)?;
    Ok(conn)
}

pub(super) fn merge_independent_databases(
    source_root: &std::path::Path,
    target_root: &std::path::Path,
    inputs: &[&PathBuf],
    credential_key_compatibility: Option<&(String, bool)>,
    report: &mut RecoveryMergeReport,
) {
    for relative in inputs {
        let Some(file_name) = relative.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        let source = source_root.join(relative);
        let (maximum_version, tables): (u32, &[&str]) = match file_name {
            ui_preferences::UI_PREFS_DB_FILE => {
                (ui_preferences::CURRENT_SCHEMA_VERSION, &["preferences"])
            }
            tap_data::TAP_DB_FILE => (
                tap_data::CURRENT_TAP_SCHEMA_VERSION,
                &["tap_config", "browser_identities"],
            ),
            tap_data::BROWSER_HISTORY_DB_FILE => (
                tap_data::CURRENT_BROWSER_HISTORY_SCHEMA_VERSION,
                &["browser_history"],
            ),
            tap_data::BROWSER_STATS_DB_FILE => (
                tap_data::CURRENT_BROWSER_STATS_SCHEMA_VERSION,
                &["browser_visit_stats"],
            ),
            crate::focus::store::FOCUS_DB_FILE => (
                crate::focus::store::FOCUS_SCHEMA_VERSION,
                &["focus_config", "focus_prompt_version"],
            ),
            crate::team::constants::TEAM_DB_FILE => (
                crate::team::constants::TEAM_SCHEMA_VERSION,
                &[
                    "team_role",
                    "team",
                    "team_member",
                    "team_role_memory",
                    "team_role_experience",
                ],
            ),
            crate::issues::constants::ISSUES_DB_FILE => (
                crate::issues::constants::ISSUES_SCHEMA_VERSION,
                crate::issues::constants::RECOVERY_TABLES,
            ),
            "llm_usage.db" => (1, &["llm_call_usage", "llm_image_payload"]),
            "harness_state.db" => (1, &["harness_resume_state"]),
            crate::commands::browser_credential::store::CREDENTIAL_DB_FILE => (
                crate::commands::browser_credential::store::CURRENT_SCHEMA_VERSION,
                &["browser_credentials"],
            ),
            _ => {
                report.conversations.skipped = report.conversations.skipped.saturating_add(1);
                report
                    .warnings
                    .push(format!("unsupported independent database: {file_name}"));
                continue;
            }
        };
        if file_name == crate::commands::browser_credential::store::CREDENTIAL_DB_FILE {
            let Some((target_key_id, legacy_key_available)) = credential_key_compatibility else {
                report.conversations.failed = report.conversations.failed.saturating_add(1);
                report
                    .warnings
                    .push("browser credential keyring is unavailable".to_owned());
                continue;
            };
            let compatible = merge_db::credential_key_ids(&source).is_ok_and(|key_ids| {
                key_ids.iter().all(|key_id| {
                    key_id == target_key_id || (key_id == "legacy_global" && *legacy_key_available)
                })
            });
            if !compatible {
                report.conversations.failed = report.conversations.failed.saturating_add(1);
                report.warnings.push(
                    "browser_credentials.db uses a key unavailable to the target account"
                        .to_owned(),
                );
                continue;
            }
        }
        let target_path = target_root.join(relative);
        if !target_path.exists() {
            let copied = merge_db::validate_independent_database(&source, maximum_version)
                .map_err(|error| error.message)
                .and_then(|_| remove_stale_sidecars(&target_path))
                .and_then(|_| merge::snapshot_sqlite_file(&source, &target_path));
            if file_name == crate::issues::constants::ISSUES_DB_FILE {
                // 整文件放进来的库可能停在旧版本或缺兜底列：作废本进程的「已迁移」标记。
                crate::issues::store::forget_verified(target_root);
            }
            match copied {
                Ok(()) => {
                    report.conversations.imported = report.conversations.imported.saturating_add(1)
                }
                Err(error) => {
                    report.conversations.failed = report.conversations.failed.saturating_add(1);
                    report.warnings.push(format!("{file_name}: {error}"));
                }
            }
            continue;
        }
        let merged = match file_name {
            ui_preferences::UI_PREFS_DB_FILE => {
                ui_preferences::open_db(target_root).and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                })
            }
            tap_data::TAP_DB_FILE => tap_data::tap_conn(target_root).and_then(|mut target| {
                merge_db::merge_independent_database(&source, &mut target, maximum_version, tables)
            }),
            tap_data::BROWSER_HISTORY_DB_FILE => {
                tap_data::history_conn(target_root).and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                })
            }
            tap_data::BROWSER_STATS_DB_FILE => {
                tap_data::stats_conn(target_root).and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                })
            }
            crate::focus::store::FOCUS_DB_FILE => crate::focus::store::open(target_root)
                .map_err(|message| SerializableError::new(codes::TARGET_DB_FAILED, message))
                .and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                }),
            crate::team::constants::TEAM_DB_FILE => crate::team::store::open(target_root)
                .map_err(|message| SerializableError::new(codes::TARGET_DB_FAILED, message))
                .and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                }),
            crate::issues::constants::ISSUES_DB_FILE => crate::issues::store::open(target_root)
                .map_err(|message| SerializableError::new(codes::TARGET_DB_FAILED, message))
                .and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                }),
            "llm_usage.db" | "harness_state.db" => {
                open_target(&target_path, file_name).and_then(|mut target| {
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                })
            }
            crate::commands::browser_credential::store::CREDENTIAL_DB_FILE => {
                open_target(&target_path, file_name).and_then(|mut target| {
                    crate::commands::browser_credential::store::migrate(&target).map_err(
                        |error| {
                            SerializableError::new(
                                codes::TARGET_DB_FAILED,
                                format!("migrate target {file_name}: {error}"),
                            )
                        },
                    )?;
                    merge_db::merge_independent_database(
                        &source,
                        &mut target,
                        maximum_version,
                        tables,
                    )
                })
            }
            _ => unreachable!("supported databases are exhaustively matched above"),
        };
        match merged {
            Ok(result) => {
                add_independent_counter(&mut report.conversations, result.counter);
                report.warnings.extend(result.warnings);
            }
            Err(error) => {
                report.conversations.failed = report.conversations.failed.saturating_add(1);
                report
                    .warnings
                    .push(format!("{file_name}: {}", error.message));
            }
        }
    }
}
