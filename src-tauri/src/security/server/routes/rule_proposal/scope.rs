use super::super::super::SecurityState;
use super::super::project_instructions::{
    project_ruleset_context, resolve_project_member_for_proposal, ResolvedProjectRoot,
};
use crate::remote::{exec, sftp};
use crate::security::rule_proposal::constants::{
    ERROR_SCOPE_INVALID, LEGACY_RULE_DIR, OVERRIDE_FILE_NAME, TARGET_BACKEND_LOCAL,
    TARGET_BACKEND_REMOTE, TARGET_FILE_NAME, TARGET_KIND_AGENTS, TARGET_KIND_OVERRIDE,
};
use crate::security::rule_proposal::listing::{local_names, remote_names};
use crate::security::rule_proposal::names::{matching_names, variant_names};
use crate::security::rule_proposal::types::RuleProposalInheritedRule;
use crate::security::rule_proposal::{io, remote_io};
use russh_sftp::client::SftpSession;
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub(super) enum ProposalTargetLocation {
    Local {
        root: PathBuf,
        target: PathBuf,
    },
    Remote {
        profile_id: String,
        root: String,
        target: String,
    },
}

pub(super) struct ProposalScope {
    pub workspace_uuid: String,
    pub member_id: String,
    pub member_name: String,
    pub target_path: String,
    pub scope_root: String,
    pub target_kind: String,
    pub target_backend: String,
    pub chain_revision: String,
    pub inherited_rules: Vec<RuleProposalInheritedRule>,
    pub override_impact: bool,
    pub replaces_legacy: Vec<String>,
    pub location: ProposalTargetLocation,
}

pub(super) async fn proposal_scope(
    state: &SecurityState,
    thread_id: &str,
    member_id: Option<&str>,
    target_path: &str,
) -> Result<ProposalScope, String> {
    let target_path = normalize_target(target_path)?;
    let member = resolve_project_member_for_proposal(state, thread_id, member_id)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: {error}"))?;
    let context = project_ruleset_context(state, &member, &target_path)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: {error}"))?;
    let scope_root = target_path
        .rsplit_once('/')
        .map(|(scope, _)| scope)
        .unwrap_or("")
        .to_string();
    let target_kind = if target_path.ends_with(OVERRIDE_FILE_NAME) {
        TARGET_KIND_OVERRIDE
    } else {
        TARGET_KIND_AGENTS
    }
    .to_string();
    let inherited_rules = context
        .inherited_rules
        .into_iter()
        .map(|entry| RuleProposalInheritedRule {
            relative_path: entry.relative_path,
            source_kind: entry.source_kind,
            scope_root: entry.scope_root,
            content_hash: entry.content_hash,
            deprecated_source: entry.deprecated_source,
        })
        .collect();

    let (target_backend, location, override_impact, replaces_legacy) = match member.root {
        ResolvedProjectRoot::Local(root) => {
            let target = io::validated_relative_target(&root, &target_path)?;
            let (override_impact, replaces_legacy) =
                local_impacts(&root, &scope_root, &target_kind);
            (
                TARGET_BACKEND_LOCAL.to_string(),
                ProposalTargetLocation::Local { root, target },
                override_impact,
                replaces_legacy,
            )
        }
        ResolvedProjectRoot::Remote { profile_id, root } => {
            let session = state
                .remote
                .session(&profile_id)
                .await
                .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote session: {error}"))?;
            let remote_os = session.remote_os().await;
            if !matches!(remote_os.as_str(), "Linux" | "Darwin" | "FreeBSD") {
                return Err(format!(
                    "{ERROR_SCOPE_INVALID}: remote atomic proposal requires a POSIX host"
                ));
            }
            let sftp_session = session
                .sftp()
                .await
                .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote sftp: {error}"))?;
            let target = remote_io::validated_target(&sftp_session, &root, &target_path).await?;
            let (override_impact, replaces_legacy) =
                remote_impacts(&sftp_session, &root, &scope_root, &target_kind).await?;
            (
                TARGET_BACKEND_REMOTE.to_string(),
                ProposalTargetLocation::Remote {
                    profile_id,
                    root,
                    target,
                },
                override_impact,
                replaces_legacy,
            )
        }
    };

    Ok(ProposalScope {
        workspace_uuid: member.workspace_uuid,
        member_id: member.member_id,
        member_name: member.member_name,
        target_path,
        scope_root,
        target_kind,
        target_backend,
        chain_revision: context.chain_revision,
        inherited_rules,
        override_impact,
        replaces_legacy,
        location,
    })
}

pub(super) async fn read_target(
    state: &SecurityState,
    scope: &ProposalScope,
) -> Result<(bool, String), String> {
    match &scope.location {
        ProposalTargetLocation::Local { target, .. } => io::read_target(target),
        ProposalTargetLocation::Remote {
            profile_id, target, ..
        } => {
            let sftp_session = state
                .remote
                .sftp(profile_id)
                .await
                .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote sftp: {error}"))?;
            remote_io::read_target(&sftp_session, target).await
        }
    }
}

pub(super) async fn tracked_state(
    state: &SecurityState,
    scope: &ProposalScope,
    before_exists: bool,
) -> bool {
    if !before_exists {
        return false;
    }
    match &scope.location {
        ProposalTargetLocation::Local { root, target } => {
            let status = crate::git_status::load_git_status(root, std::slice::from_ref(root)).await;
            let Ok(status) = status else { return false };
            if !status.is_repo {
                return false;
            }
            let relative = target.strip_prefix(root).unwrap_or(target);
            !status.changes.iter().any(|change| {
                let path = Path::new(&change.path);
                path.strip_prefix(root).unwrap_or(path) == relative
                    && change.status == crate::git_status::GitChangeKind::Untracked
            })
        }
        ProposalTargetLocation::Remote {
            profile_id, root, ..
        } => {
            let Ok(session) = state.remote.session(profile_id).await else {
                return false;
            };
            let command = format!(
                "git -C {} ls-files --error-unmatch -- {} >/dev/null 2>&1",
                exec::quote_posix(root),
                exec::quote_posix(&scope.target_path)
            );
            exec::run(&session, &command)
                .await
                .is_ok_and(|output| output.exit_code == 0)
        }
    }
}

fn normalize_target(target_path: &str) -> Result<String, String> {
    if target_path.contains('\\') {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target_path must use forward slashes"
        ));
    }
    let target = target_path.trim();
    let segments = target.split('/').collect::<Vec<_>>();
    if target.is_empty()
        || target.starts_with('/')
        || target.contains(':')
        || segments
            .iter()
            .any(|segment| segment.is_empty() || matches!(*segment, "." | ".."))
        || segments
            .iter()
            .any(|segment| matches!(*segment, ".git" | LEGACY_RULE_DIR))
        || !segments
            .last()
            .is_some_and(|name| matches!(*name, TARGET_FILE_NAME | OVERRIDE_FILE_NAME))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target_path must be a relative AGENTS.md or AGENTS.override.md"
        ));
    }
    Ok(target.to_string())
}

fn local_impacts(root: &Path, scope_root: &str, target_kind: &str) -> (bool, Vec<String>) {
    let directory = if scope_root.is_empty() {
        root.to_path_buf()
    } else {
        root.join(scope_root)
    };
    let mut seen = std::collections::HashSet::new();
    let formal_agents = directory.join(TARGET_FILE_NAME);
    if formal_agents.is_file() {
        seen.insert(local_file_identity(formal_agents));
    }
    let mut legacy = Vec::new();
    let names = local_names(&directory).unwrap_or_default();
    for name in variant_names(&names, TARGET_FILE_NAME) {
        let candidate = directory.join(name);
        if candidate.is_file() {
            let identity = local_file_identity(candidate);
            if seen.insert(identity) {
                legacy.push(scoped_path(scope_root, name));
            }
        }
    }
    if scope_root.is_empty() {
        let legacy_dir = root.join(LEGACY_RULE_DIR);
        let names = local_names(&legacy_dir).unwrap_or_default();
        for name in matching_names(&names, TARGET_FILE_NAME) {
            let relative = format!("{LEGACY_RULE_DIR}/{name}");
            let candidate = root.join(&relative);
            if candidate.is_file() {
                let identity = local_file_identity(candidate);
                if !seen.insert(identity) {
                    continue;
                }
                legacy.push(relative);
            }
        }
    }
    let override_impact = target_kind == TARGET_KIND_OVERRIDE
        && (directory.join(TARGET_FILE_NAME).is_file() || !legacy.is_empty());
    (override_impact, legacy)
}

fn local_file_identity(path: PathBuf) -> String {
    let canonical = path.canonicalize().unwrap_or(path);
    let display = canonical.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        display.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        display
    }
}

async fn remote_impacts(
    sftp_session: &SftpSession,
    root: &str,
    scope_root: &str,
    target_kind: &str,
) -> Result<(bool, Vec<String>), String> {
    let trimmed_root = root.trim_end_matches('/');
    let root = if trimmed_root.is_empty() {
        "/"
    } else {
        trimmed_root
    };
    let directory = if scope_root.is_empty() {
        root.to_string()
    } else {
        sftp::join_remote(root, scope_root)
    };
    let mut legacy = Vec::new();
    let names = remote_impact_names(sftp_session, &directory).await?;
    for name in variant_names(&names, TARGET_FILE_NAME) {
        legacy.push(scoped_path(scope_root, name));
    }
    if scope_root.is_empty() {
        let legacy_dir = sftp::join_remote(root, LEGACY_RULE_DIR);
        if sftp::exists(sftp_session, &legacy_dir)
            .await
            .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote legacy check: {error}"))?
        {
            let names = remote_impact_names(sftp_session, &legacy_dir).await?;
            for name in matching_names(&names, TARGET_FILE_NAME) {
                legacy.push(format!("{LEGACY_RULE_DIR}/{name}"));
            }
        }
    }
    let standard_exists = sftp::exists(
        sftp_session,
        &sftp::join_remote(&directory, TARGET_FILE_NAME),
    )
    .await
    .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote standard check: {error}"))?;
    Ok((
        target_kind == TARGET_KIND_OVERRIDE && (standard_exists || !legacy.is_empty()),
        legacy,
    ))
}

async fn remote_impact_names(
    sftp_session: &SftpSession,
    directory: &str,
) -> Result<Vec<String>, String> {
    remote_names(sftp_session, directory)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote impact check: {error}"))
}

fn scoped_path(scope_root: &str, name: &str) -> String {
    if scope_root.is_empty() {
        name.to_string()
    } else {
        format!("{scope_root}/{name}")
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
