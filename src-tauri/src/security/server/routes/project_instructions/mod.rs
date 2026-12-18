//! 系统级工作区 Agent 指令层级解析。
//!
//! 路由只接受可信 `thread_id`、member ID/别名和相对目标路径；它不是 Agent Tool，
//! 不接受绝对根，也不会放宽通用文件接口对规则文件和 `.stabledge` 的保护。

mod contracts;
mod discovery;
mod index;
mod remote_find;
mod remote_index;
pub(crate) mod remote_index_cache;

use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::path_norm::{norm, path_starts_with, strip_unc_prefix, strip_verbatim_str};
use crate::security::thread_scope::{ProjectMemoryScope, ThreadScope};
use crate::storage::db::constants::WORKSPACE_KIND_SSH;
use axum::{extract::State, Json};
use contracts::{
    empty_response, normalize_target_path, ProjectInstructionsRequest, ProjectInstructionsResponse,
    ProjectMemberRoot, ERROR_MEMBER_INVALID, ERROR_MEMBER_UNKNOWN,
};
use discovery::{discover_local, discover_remote};
use index::attach_workspace_index;
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub(super) enum ResolvedProjectRoot {
    Local(PathBuf),
    Remote { profile_id: String, root: String },
}

#[derive(Clone)]
pub(super) struct ResolvedProjectMember {
    pub workspace_uuid: String,
    pub member_id: String,
    pub member_name: String,
    pub root: ResolvedProjectRoot,
}

#[derive(Clone)]
pub(super) struct ProjectRuleSource {
    pub relative_path: String,
    pub source_kind: String,
    pub scope_root: String,
    pub content_hash: String,
    pub deprecated_source: bool,
}

pub(super) struct ProjectRulesetContext {
    pub chain_revision: String,
    pub inherited_rules: Vec<ProjectRuleSource>,
}

fn project_members(
    scope: &ThreadScope,
    workspace_uuid: Option<&str>,
) -> Result<Vec<ProjectMemberRoot>, SecurityError> {
    let members = match scope {
        ThreadScope::Local { root } => vec![ProjectMemberRoot::Local {
            member_id: workspace_uuid.unwrap_or("primary").to_string(),
            member_name: "primary".to_string(),
            root: root.clone(),
        }],
        ThreadScope::Remote { profile_id, root } => vec![ProjectMemberRoot::Remote {
            member_id: workspace_uuid.unwrap_or("primary").to_string(),
            member_name: "primary".to_string(),
            profile_id: profile_id.clone(),
            root: root.clone(),
        }],
        ThreadScope::Composite { members, .. } => {
            let mut resolved = Vec::with_capacity(members.len());
            for member in members {
                if member.kind == WORKSPACE_KIND_SSH {
                    let profile_id = member.ssh_profile_id.clone().ok_or_else(|| {
                        SecurityError::Validation(format!(
                            "{ERROR_MEMBER_INVALID}: SSH member is missing profile"
                        ))
                    })?;
                    resolved.push(ProjectMemberRoot::Remote {
                        member_id: member.workspace_uuid.clone(),
                        member_name: member.name.clone(),
                        profile_id,
                        root: member.path.to_string_lossy().to_string(),
                    });
                } else {
                    resolved.push(ProjectMemberRoot::Local {
                        member_id: member.workspace_uuid.clone(),
                        member_name: member.name.clone(),
                        root: member.path.clone(),
                    });
                }
            }
            resolved
        }
        ThreadScope::Global | ThreadScope::Unknown => Vec::new(),
    };
    Ok(members)
}

fn uses_unbound_tool_baseline(scope: &ThreadScope, has_tool_path: bool) -> bool {
    has_tool_path && matches!(scope, ThreadScope::Global | ThreadScope::Unknown)
}

pub(super) async fn resolve_project_member_for_proposal(
    state: &SecurityState,
    thread_id: &str,
    requested_member: Option<&str>,
) -> Result<ResolvedProjectMember, SecurityError> {
    if thread_id.trim().is_empty() {
        return Err(SecurityError::Validation(
            "PROJECT_INSTRUCTIONS_MEMBER_INVALID: thread required".to_string(),
        ));
    }
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    let (scope, memory_scope) = tokio::join!(
        resolver.resolve_async(thread_id),
        resolver.project_memory_scope_async(thread_id)
    );
    let workspace_uuid = match memory_scope {
        ProjectMemoryScope::Project { workspace_uuid } => workspace_uuid,
        ProjectMemoryScope::Global | ProjectMemoryScope::Unknown => {
            return Err(SecurityError::Validation(
                "PROJECT_INSTRUCTIONS_MEMBER_INVALID: project thread required".to_string(),
            ));
        }
    };
    let member = select_proposal_project_member(
        project_members(&scope, Some(&workspace_uuid))?,
        requested_member,
    )?;
    let member_id = member.member_id().to_string();
    let member_name = member.member_name().to_string();
    let root = match member {
        ProjectMemberRoot::Local { root, .. } => ResolvedProjectRoot::Local(root),
        ProjectMemberRoot::Remote {
            profile_id, root, ..
        } => ResolvedProjectRoot::Remote { profile_id, root },
    };
    Ok(ResolvedProjectMember {
        workspace_uuid,
        member_id,
        member_name,
        root,
    })
}

fn select_proposal_project_member(
    members: Vec<ProjectMemberRoot>,
    requested_member: Option<&str>,
) -> Result<ProjectMemberRoot, SecurityError> {
    if members.len() > 1 && requested_member.map(str::trim).unwrap_or("").is_empty() {
        return Err(SecurityError::Validation(format!(
            "{ERROR_MEMBER_INVALID}: composite proposal requires member_id"
        )));
    }
    select_project_member(members, requested_member)?.ok_or_else(|| {
        SecurityError::Validation(format!("{ERROR_MEMBER_UNKNOWN}: workspace has no members"))
    })
}

pub(super) async fn project_ruleset_context(
    state: &SecurityState,
    member: &ResolvedProjectMember,
    target_path: &str,
) -> Result<ProjectRulesetContext, SecurityError> {
    let (normalized_target, target_segments) = normalize_target_path(Some(target_path))?;
    let private_member = match &member.root {
        ResolvedProjectRoot::Local(root) => ProjectMemberRoot::Local {
            member_id: member.member_id.clone(),
            member_name: member.member_name.clone(),
            root: root.clone(),
        },
        ResolvedProjectRoot::Remote { profile_id, root } => ProjectMemberRoot::Remote {
            member_id: member.member_id.clone(),
            member_name: member.member_name.clone(),
            profile_id: profile_id.clone(),
            root: root.clone(),
        },
    };
    let response = match (&private_member, &member.root) {
        (local @ ProjectMemberRoot::Local { .. }, ResolvedProjectRoot::Local(root)) => {
            discover_local(
                local,
                root,
                normalized_target.clone(),
                &target_segments,
                false,
            )
            .await?
        }
        (
            remote @ ProjectMemberRoot::Remote { .. },
            ResolvedProjectRoot::Remote { profile_id, root },
        ) => {
            discover_remote(
                state,
                remote,
                profile_id,
                root,
                normalized_target.clone(),
                &target_segments,
                false,
            )
            .await?
        }
        _ => unreachable!("project member root variant mismatch"),
    };
    let scope_root = normalized_target
        .rsplit_once('/')
        .map(|(scope, _)| scope)
        .unwrap_or("");
    let inherited_rules = response
        .entries
        .into_iter()
        .filter(|entry| entry.scope_root != scope_root)
        .map(|entry| ProjectRuleSource {
            relative_path: entry.relative_path,
            source_kind: entry.source_kind,
            scope_root: entry.scope_root,
            content_hash: entry.content_hash,
            deprecated_source: entry.deprecated_source,
        })
        .collect();
    Ok(ProjectRulesetContext {
        chain_revision: response.ruleset_revision,
        inherited_rules,
    })
}

fn select_project_member(
    members: Vec<ProjectMemberRoot>,
    requested: Option<&str>,
) -> Result<Option<ProjectMemberRoot>, SecurityError> {
    let requested = requested.map(str::trim).filter(|value| !value.is_empty());
    let Some(requested) = requested else {
        return Ok(members.into_iter().next());
    };
    members
        .into_iter()
        .find(|member| {
            member.member_id() == requested || member.member_name().eq_ignore_ascii_case(requested)
        })
        .map(Some)
        .ok_or_else(|| {
            SecurityError::Validation(format!("{ERROR_MEMBER_UNKNOWN}: unknown workspace member"))
        })
}

fn split_member_alias(path: &str) -> Option<(String, String)> {
    let normalized = path.replace('\\', "/");
    let (alias, rest) = normalized.split_once(':')?;
    if alias.is_empty() || !rest.starts_with('/') {
        return None;
    }
    Some((alias.to_string(), rest.trim_start_matches('/').to_string()))
}

fn local_relative_path(root: &Path, tool_path: &Path) -> Option<String> {
    let normalized_root = norm(root);
    let mut cursor = tool_path;
    let mut missing = Vec::new();
    while !cursor.exists() {
        missing.push(cursor.file_name()?.to_os_string());
        cursor = cursor.parent()?;
    }
    let mut normalized_target = norm(cursor);
    for segment in missing.into_iter().rev() {
        normalized_target.push(segment);
    }
    if !path_starts_with(&normalized_target, &normalized_root) {
        return None;
    }
    strip_unc_prefix(&normalized_target)
        .strip_prefix(strip_unc_prefix(&normalized_root))
        .ok()
        .map(|relative| relative.to_string_lossy().replace('\\', "/"))
}

fn remote_relative_path(root: &str, tool_path: &str) -> Option<String> {
    let trimmed_root = root.trim_end_matches('/');
    let root = if trimmed_root.is_empty() {
        "/"
    } else {
        trimmed_root
    };
    let trimmed_target = tool_path.trim_end_matches('/');
    let target = if trimmed_target.is_empty() && tool_path.starts_with('/') {
        "/"
    } else {
        trimmed_target
    };
    if target == root {
        return Some(String::new());
    }
    if root == "/" {
        return target.strip_prefix('/').map(str::to_string);
    }
    target
        .strip_prefix(root)
        .and_then(|relative| relative.strip_prefix('/'))
        .map(str::to_string)
}

fn resolve_tool_target(
    members: &[ProjectMemberRoot],
    requested_member: Option<&str>,
    tool_path: &str,
    external_baseline: bool,
) -> Result<(ProjectMemberRoot, String, Vec<String>), SecurityError> {
    let tool_path = &*strip_verbatim_str(tool_path.trim());
    let local_path = PathBuf::from(tool_path);
    let contained_absolute = local_path.is_absolute()
        && members.iter().any(|member| {
            matches!(
                member,
                ProjectMemberRoot::Local { root, .. }
                    if local_relative_path(root, &local_path).is_some()
            )
        });
    if let Some((alias, relative)) = split_member_alias(tool_path).filter(|(alias, _)| {
        let known_alias = members.iter().any(|member| {
            member.member_id() == alias || member.member_name().eq_ignore_ascii_case(alias)
        });
        (known_alias && !contained_absolute) || !(alias.len() == 1 && local_path.is_absolute())
    }) {
        let member = select_project_member(members.to_vec(), Some(&alias))?.ok_or_else(|| {
            SecurityError::Validation(format!("{ERROR_MEMBER_UNKNOWN}: workspace has no members"))
        })?;
        if let Some(requested) = requested_member.filter(|value| !value.trim().is_empty()) {
            if member.member_id() != requested
                && !member.member_name().eq_ignore_ascii_case(requested)
            {
                return Err(SecurityError::Validation(format!(
                    "{ERROR_MEMBER_UNKNOWN}: member_id conflicts with tool path alias"
                )));
            }
        }
        let (target, segments) = normalize_target_path(Some(&relative))?;
        return Ok((member, target, segments));
    }

    if local_path.is_absolute() || tool_path.starts_with('/') {
        let mut matches: Vec<(usize, ProjectMemberRoot, String)> = Vec::new();
        for member in members {
            match member {
                ProjectMemberRoot::Local { root, .. } if local_path.is_absolute() => {
                    if let Some(relative) = local_relative_path(root, &local_path) {
                        matches.push((root.components().count(), member.clone(), relative));
                    }
                }
                ProjectMemberRoot::Remote { root, .. } if tool_path.starts_with('/') => {
                    if let Some(relative) = remote_relative_path(root, tool_path) {
                        matches.push((root.len(), member.clone(), relative));
                    }
                }
                _ => {}
            }
        }
        let Some((_, member, relative)) = matches.into_iter().max_by_key(|item| item.0) else {
            if external_baseline {
                let member = select_project_member(members.to_vec(), requested_member)?
                    .ok_or_else(|| {
                        SecurityError::Validation(format!(
                            "{ERROR_MEMBER_UNKNOWN}: workspace has no members"
                        ))
                    })?;
                return Ok((member, String::new(), Vec::new()));
            }
            return Err(SecurityError::Validation(format!(
                "{}: absolute tool path is outside workspace members",
                contracts::ERROR_TARGET_INVALID
            )));
        };
        if let Some(requested) = requested_member.filter(|value| !value.trim().is_empty()) {
            if member.member_id() != requested
                && !member.member_name().eq_ignore_ascii_case(requested)
            {
                return Err(SecurityError::Validation(format!(
                    "{ERROR_MEMBER_UNKNOWN}: member_id conflicts with absolute tool path"
                )));
            }
        }
        let (target, segments) = normalize_target_path(Some(&relative))?;
        return Ok((member, target, segments));
    }

    let member = select_project_member(members.to_vec(), requested_member)?.ok_or_else(|| {
        SecurityError::Validation(format!("{ERROR_MEMBER_UNKNOWN}: workspace has no members"))
    })?;
    let (target, segments) = normalize_target_path(Some(tool_path))?;
    Ok((member, target, segments))
}

/// `POST /secure/project-instructions/read` — 按 thread、member 和目标路径解析规则链。
pub(crate) async fn read_project_instructions(
    State(state): State<SecurityState>,
    Json(request): Json<ProjectInstructionsRequest>,
) -> Result<Json<ProjectInstructionsResponse>, SecurityError> {
    let thread_id = request.thread_id.trim();
    if thread_id.is_empty() {
        return Err(SecurityError::Validation("thread_id 不能为空".to_string()));
    }
    if request.tool_path.is_some() && request.target_path.is_some() {
        return Err(SecurityError::Validation(format!(
            "{}: tool_path and target_path are mutually exclusive",
            contracts::ERROR_TARGET_INVALID
        )));
    }
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    let (scope, memory_scope) = tokio::join!(
        resolver.resolve_async(thread_id),
        resolver.project_memory_scope_async(thread_id)
    );
    let workspace_uuid = match memory_scope {
        ProjectMemoryScope::Project { workspace_uuid } => Some(workspace_uuid),
        ProjectMemoryScope::Global | ProjectMemoryScope::Unknown => None,
    };
    let members = project_members(&scope, workspace_uuid.as_deref())?;
    if uses_unbound_tool_baseline(&scope, request.tool_path.is_some()) {
        // 全局对话和尚未落库的新对话没有项目规则根。此时返回空基线，工具本身仍由
        // FileSecurityGuard 执行既有路径授权；只有真实项目成员存在时才做路径级规则解析。
        // 不能让规则发现层把“没有项目规则”误判成工具权限失败。
        return Ok(Json(empty_response("", "", String::new())));
    }
    let (selected, target_path, target_segments) =
        if let Some(tool_path) = request.tool_path.as_deref() {
            let (member, target, segments) = resolve_tool_target(
                &members,
                request.member_id.as_deref(),
                tool_path,
                request.external_baseline,
            )?;
            (Some(member), target, segments)
        } else {
            let (target, segments) = normalize_target_path(request.target_path.as_deref())?;
            (
                select_project_member(members.clone(), request.member_id.as_deref())?,
                target,
                segments,
            )
        };
    let mut result = match selected.as_ref() {
        Some(member @ ProjectMemberRoot::Local { root, .. }) => {
            discover_local(
                member,
                root,
                target_path.clone(),
                &target_segments,
                request.target_is_directory,
            )
            .await?
        }
        Some(
            member @ ProjectMemberRoot::Remote {
                profile_id, root, ..
            },
        ) => {
            discover_remote(
                &state,
                member,
                profile_id,
                root,
                target_path.clone(),
                &target_segments,
                request.target_is_directory,
            )
            .await?
        }
        None => empty_response("", "", target_path),
    };
    if request.include_index && !members.is_empty() {
        attach_workspace_index(&state, &members, &mut result).await?;
    }
    tracing::debug!(
        "project instructions: configured={} member={} target_depth={} entries={} deprecated={} bytes={} fingerprint={}",
        result.configured,
        result.member_id,
        target_segments.len(),
        result.entries.len(),
        result.deprecated_source,
        result.byte_count,
        result.fingerprint
    );
    Ok(Json(result))
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "tests/path_resolution.rs"]
mod path_resolution_tests;
