//! 恢复计划的组成：合并选项 → 源输入文件 / 合并域 / plan hash，以及从 session 反推选项。

use super::{RecoveryDomain, RecoveryMergeOptions, RecoverySession};
use crate::storage::db::USER_DB_FILE;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

pub(super) fn recovery_inputs(options: RecoveryMergeOptions) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if options.conversations || options.skills || options.comprehensive {
        paths.push(PathBuf::from(USER_DB_FILE));
        paths.push(PathBuf::from(format!("{USER_DB_FILE}-wal")));
    }
    if options.conversations {
        paths.push(PathBuf::from(crate::state::paths::CONVERSATIONS));
    }
    if options.skills {
        paths.push(PathBuf::from(crate::state::paths::SKILLS));
    }
    if options.tasks {
        paths.push(PathBuf::from(crate::state::paths::TASKS));
    }
    if options.comprehensive {
        paths.push(PathBuf::from(crate::state::paths::MEMORY));
    }
    paths.sort();
    paths.dedup();
    paths
}

pub(super) fn recovery_domains(options: RecoveryMergeOptions) -> Vec<RecoveryDomain> {
    let mut domains = Vec::new();
    if options.comprehensive {
        domains.push(RecoveryDomain::Workspace);
    }
    if options.tasks {
        domains.push(RecoveryDomain::Tasks);
    }
    if options.conversations {
        domains.push(RecoveryDomain::Conversations);
        domains.push(RecoveryDomain::Bindings);
    }
    if options.comprehensive {
        domains.extend([
            RecoveryDomain::Memory,
            RecoveryDomain::Output,
            RecoveryDomain::Configuration,
            RecoveryDomain::Plugins,
            RecoveryDomain::ManagedFiles,
        ]);
    }
    if options.skills {
        domains.push(RecoveryDomain::Skills);
    }
    domains.push(RecoveryDomain::Finalize);
    domains
}

pub(super) fn recovery_plan_hash(
    source_fingerprint: &str,
    target_scope: &crate::state::AccountScopeToken,
    options: RecoveryMergeOptions,
) -> Result<String, String> {
    let encoded = serde_json::to_vec(&(source_fingerprint, target_scope, options))
        .map_err(|error| format!("serialize recovery plan: {error}"))?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

pub(super) fn merge_options_for_session(session: &RecoverySession) -> RecoveryMergeOptions {
    let has = |domain| {
        session
            .checkpoints
            .iter()
            .any(|checkpoint| checkpoint.domain == domain)
    };
    RecoveryMergeOptions {
        conversations: has(RecoveryDomain::Conversations),
        skills: has(RecoveryDomain::Skills),
        tasks: has(RecoveryDomain::Tasks),
        comprehensive: has(RecoveryDomain::Workspace),
    }
}
