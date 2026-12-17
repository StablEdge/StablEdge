//! apply 的后半段：按依赖顺序逐域合并、逐域持久化 checkpoint；硬失败时回滚到目标快照。

use super::*;
use std::path::Path;

/// 合并顺序：被引用的域在前（工作区、任务先于对话），Skill 最后（完成后要重载运行时）。
const ORDERED_DOMAINS: [RecoveryDomain; 10] = [
    RecoveryDomain::Workspace,
    RecoveryDomain::Tasks,
    RecoveryDomain::Conversations,
    RecoveryDomain::Bindings,
    RecoveryDomain::Memory,
    RecoveryDomain::Output,
    RecoveryDomain::Configuration,
    RecoveryDomain::Plugins,
    RecoveryDomain::ManagedFiles,
    RecoveryDomain::Skills,
];

/// 照搬的非秘密设置文件（`<user_root>/` 下）：目标没有才复制，内容不同记冲突。
const SETTINGS_FILES: [&str; 2] = ["general_settings.json", "web_research_prefs.json"];

/// 独立 SQLite 库的扩展名。
const DB_EXTENSION: &str = "db";

/// 浏览器凭据库 key 兼容性 `(key_id, 有无旧 key)`，原样交给 `merge_independent_databases`。
pub(super) type KeyCompat<'a> = Option<&'a (String, bool)>;

/// 逐域执行未完成的 checkpoint。来源库读不了的域记一次失败后继续；其它错误回滚并返回。
pub(super) fn merge_domains(
    store: &RecoverySessionStore,
    journal: &mut RecoverySession,
    target_root: &Path,
    keys: KeyCompat<'_>,
) -> Result<(), SerializableError> {
    for domain in ORDERED_DOMAINS {
        let Some(index) = journal
            .checkpoints
            .iter()
            .position(|checkpoint| checkpoint.domain == domain && !checkpoint.completed)
        else {
            continue;
        };
        let Some(report) = merge_domain(domain, journal, target_root, keys) else {
            continue;
        };
        match report {
            Ok(report) => {
                let counter = match domain {
                    RecoveryDomain::Tasks => report.tasks,
                    RecoveryDomain::Conversations => report.conversations,
                    RecoveryDomain::Skills => report.skills,
                    _ => report.conversations,
                };
                let checkpoint = &mut journal.checkpoints[index];
                checkpoint.counter = copy_counter(counter);
                checkpoint.error =
                    (!report.warnings.is_empty()).then(|| report.warnings.join("; "));
                checkpoint.completed = true;
                store
                    .persist(journal)
                    .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
            }
            Err(error) if error.code == codes::SOURCE_DB_UNREADABLE => {
                let checkpoint = &mut journal.checkpoints[index];
                checkpoint.counter.failed = 1;
                checkpoint.error = Some(error.message);
                checkpoint.completed = true;
                store
                    .persist(journal)
                    .map_err(|persist| SerializableError::new(codes::SESSION_FAILED, persist))?;
            }
            Err(error) => return Err(roll_back(store, journal, index, target_root, error)),
        }
    }
    Ok(())
}

/// 单个域的合并；`None` 表示这个域不在执行阶段处理（`Finalize`）。
fn merge_domain(
    domain: RecoveryDomain,
    journal: &RecoverySession,
    to: &Path,
    keys: KeyCompat<'_>,
) -> Option<Result<RecoveryMergeReport, SerializableError>> {
    let from = journal.source_root.as_path();
    let only = |conversations, skills, tasks| RecoveryMergeOptions {
        conversations,
        skills,
        tasks,
        comprehensive: false,
    };
    Some(match domain {
        RecoveryDomain::Tasks => merge::merge_source(from, to, only(false, false, true)),
        RecoveryDomain::Conversations => merge::merge_source(from, to, only(true, false, false)),
        RecoveryDomain::Skills => merge::merge_source(from, to, only(false, true, false)),
        RecoveryDomain::Workspace
        | RecoveryDomain::Bindings
        | RecoveryDomain::Memory
        | RecoveryDomain::Output
        | RecoveryDomain::Configuration => {
            merge_db::merge_database_domain(from, to, domain).map(|result| RecoveryMergeReport {
                conversations: RecoveryMergeCounter {
                    imported: saturate(result.counter.imported),
                    updated: saturate(result.counter.updated),
                    skipped: saturate(result.counter.skipped),
                    conflicted: saturate(result.counter.conflicted),
                    failed: saturate(result.counter.failed),
                },
                warnings: result.warnings,
                ..RecoveryMergeReport::default()
            })
        }
        RecoveryDomain::Plugins => {
            let mut report = RecoveryMergeReport::default();
            report.conversations.skipped = 1;
            report.warnings.push(
                "plugin registry and plugin-owned files are report-only in desktop recovery"
                    .to_owned(),
            );
            Ok(report)
        }
        RecoveryDomain::ManagedFiles => Ok(merge_managed_files(journal, to, keys)),
        RecoveryDomain::Finalize => return None,
    })
}

/// Memory 文件树、非秘密设置文件与独立 SQLite 库；单项失败只记进报告。
fn merge_managed_files(
    journal: &RecoverySession,
    target_root: &Path,
    keys: KeyCompat<'_>,
) -> RecoveryMergeReport {
    let mut report = RecoveryMergeReport::default();
    let source = journal.source_root.join(crate::state::paths::MEMORY);
    if source.is_dir() {
        let mut counts = merge::TreeMergeCounts::default();
        let target = target_root.join(crate::state::paths::MEMORY);
        match merge::merge_managed_tree(&source, &target, &mut counts) {
            Ok(()) => {
                report.conversations.imported = counts.imported;
                report.conversations.skipped = counts.skipped;
                report.conversations.conflicted = counts.conflicted;
                if counts.conflicted > 0 {
                    report.warnings.push(format!(
                        "memory files: {} target files differ",
                        counts.conflicted
                    ));
                }
            }
            Err(error) => {
                report.conversations.failed = 1;
                report.warnings.push(format!("memory files: {error}"));
            }
        }
    }
    for relative in journal
        .source_inputs
        .iter()
        .filter(|path| SETTINGS_FILES.contains(&path.to_string_lossy().as_ref()))
    {
        let source = journal.source_root.join(relative);
        if source.is_file() {
            merge_settings_file(&source, &target_root.join(relative), relative, &mut report);
        }
    }
    let independent_databases = journal
        .source_inputs
        .iter()
        .filter(|path| {
            path.extension().and_then(|value| value.to_str()) == Some(DB_EXTENSION)
                && path.file_name().and_then(|value| value.to_str())
                    != Some(crate::storage::db::USER_DB_FILE)
                && journal.source_root.join(path).is_file()
        })
        .collect::<Vec<_>>();
    let source_root = &journal.source_root;
    merge_independent_databases(
        source_root,
        target_root,
        &independent_databases,
        keys,
        &mut report,
    );
    report
}

/// 设置文件：目标没有就复制并落盘；有就比字节，相同跳过、不同记冲突。
fn merge_settings_file(
    source: &Path,
    target: &Path,
    relative: &Path,
    report: &mut RecoveryMergeReport,
) {
    if !target.exists() {
        match std::fs::copy(source, target).and_then(|_| {
            std::fs::OpenOptions::new()
                .write(true)
                .open(target)?
                .sync_all()
        }) {
            Ok(()) => report.conversations.imported += 1,
            Err(error) => {
                report.conversations.failed += 1;
                report
                    .warnings
                    .push(format!("{}: {error}", relative.display()));
            }
        }
        return;
    }
    match (std::fs::read(source), std::fs::read(target)) {
        (Ok(left), Ok(right)) if left == right => report.conversations.skipped += 1,
        (Ok(_), Ok(_)) => {
            report.conversations.conflicted += 1;
            report
                .warnings
                .push(format!("{}: target content differs", relative.display()));
        }
        (Err(error), _) | (_, Err(error)) => {
            report.conversations.failed += 1;
            report
                .warnings
                .push(format!("{}: {error}", relative.display()));
        }
    }
}

/// 硬失败：标记失败、回滚目标快照、把回滚结果并进 checkpoint 错误后尽力持久化。
fn roll_back(
    store: &RecoverySessionStore,
    journal: &mut RecoverySession,
    index: usize,
    target_root: &Path,
    error: SerializableError,
) -> SerializableError {
    journal.state = RecoverySessionState::Failed;
    let rollback = journal
        .snapshot_root
        .as_ref()
        .ok_or_else(|| "target snapshot path missing".to_owned())
        .and_then(|snapshot| {
            merge::restore_target_snapshot(target_root, snapshot, &journal.source_inputs)
        });
    journal.checkpoints[index].error = Some(match rollback {
        Ok(()) => error.message.clone(),
        Err(rollback_error) => {
            format!(
                "{}; target rollback failed: {rollback_error}",
                error.message
            )
        }
    });
    let _ = store.persist(journal);
    error
}

fn saturate(value: u64) -> u32 {
    value.try_into().unwrap_or(u32::MAX)
}

fn copy_counter(counter: RecoveryMergeCounter) -> session::RecoveryDomainCounter {
    session::RecoveryDomainCounter {
        imported: u64::from(counter.imported),
        updated: u64::from(counter.updated),
        skipped: u64::from(counter.skipped),
        conflicted: u64::from(counter.conflicted),
        failed: u64::from(counter.failed),
    }
}
