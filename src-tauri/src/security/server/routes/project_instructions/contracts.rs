use crate::security::error::SecurityError;
use crate::security::rule_proposal::constants::{
    FORMAL_FILE_NAMES, LEGACY_RULE_DIR, TARGET_FILE_NAME,
};
use crate::security::rule_proposal::names::matching_names;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

pub(super) const MAX_BYTES: usize = 32 * 1024;
const SCHEMA_VERSION: u32 = 1;
pub(super) const ERROR_TARGET_INVALID: &str = "PROJECT_INSTRUCTIONS_TARGET_INVALID";
pub(super) const ERROR_MEMBER_UNKNOWN: &str = "PROJECT_INSTRUCTIONS_MEMBER_UNKNOWN";
pub(super) const ERROR_MEMBER_INVALID: &str = "PROJECT_INSTRUCTIONS_MEMBER_INVALID";
pub(super) const ERROR_FILE_TOO_LARGE: &str = "PROJECT_INSTRUCTIONS_FILE_TOO_LARGE";
pub(super) const ERROR_CHAIN_TOO_LARGE: &str = "PROJECT_INSTRUCTIONS_CHAIN_TOO_LARGE";

/// 一个目录内实际存在的规则候选；`path` 相对该目录，保留磁盘上的真实大小写。
#[derive(Clone)]
pub(super) struct Candidate {
    pub(super) path: String,
    pub(super) deprecated: bool,
}

/// 由目录项得到本层候选，按生效优先级排列：override → AGENTS.md → 根目录 `.stabledge/AGENTS.md`。
/// 文件名按大小写不敏感匹配；非规范拼写（如 `agents.md`）照常加载，但标记为旧名。
/// `legacy_names` 只在成员根传入（`.stabledge/` 的目录项），其它层传空。
pub(super) fn directory_candidates(names: &[String], legacy_names: &[String]) -> Vec<Candidate> {
    let mut candidates = Vec::new();
    for formal in FORMAL_FILE_NAMES {
        for name in matching_names(names, formal) {
            candidates.push(Candidate {
                path: name.to_string(),
                deprecated: name != formal,
            });
        }
    }
    for name in matching_names(legacy_names, TARGET_FILE_NAME) {
        candidates.push(Candidate {
            path: format!("{LEGACY_RULE_DIR}/{name}"),
            deprecated: true,
        });
    }
    candidates
}

#[derive(Deserialize)]
pub(crate) struct ProjectInstructionsRequest {
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) member_id: Option<String>,
    #[serde(default)]
    pub(super) target_path: Option<String>,
    #[serde(default)]
    pub(super) tool_path: Option<String>,
    #[serde(default)]
    pub(super) target_is_directory: bool,
    #[serde(default)]
    pub(super) external_baseline: bool,
    #[serde(default)]
    pub(super) include_index: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProjectInstructionEntry {
    pub(super) relative_path: String,
    pub(super) source_kind: String,
    pub(super) scope_root: String,
    pub(super) depth: usize,
    pub(super) content: String,
    pub(super) content_hash: String,
    pub(super) byte_count: usize,
    pub(super) deprecated_source: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProjectInstructionIndexEntry {
    pub(super) member_id: String,
    pub(super) member_name: String,
    pub(super) relative_path: String,
    pub(super) source_kind: String,
    pub(super) scope_root: String,
    pub(super) depth: usize,
    pub(super) content_hash: String,
    pub(super) byte_count: usize,
    pub(super) deprecated_source: bool,
}

#[derive(Serialize)]
pub(crate) struct ProjectInstructionsResponse {
    schema_version: u32,
    pub(super) configured: bool,
    pub(super) content: String,
    pub(super) source_path: String,
    pub(super) source_kind: String,
    pub(super) fingerprint: String,
    pub(super) ruleset_revision: String,
    pub(super) byte_count: usize,
    pub(super) deprecated_source: bool,
    pub(super) member_id: String,
    member_name: String,
    pub(super) target_path: String,
    pub(super) entries: Vec<ProjectInstructionEntry>,
    pub(super) index_revision: String,
    pub(super) index_complete: bool,
    pub(super) index: Vec<ProjectInstructionIndexEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ProjectMemberRoot {
    Local {
        member_id: String,
        member_name: String,
        root: PathBuf,
    },
    Remote {
        member_id: String,
        member_name: String,
        profile_id: String,
        root: String,
    },
}

impl ProjectMemberRoot {
    pub(super) fn member_id(&self) -> &str {
        match self {
            Self::Local { member_id, .. } | Self::Remote { member_id, .. } => member_id,
        }
    }

    pub(super) fn member_name(&self) -> &str {
        match self {
            Self::Local { member_name, .. } | Self::Remote { member_name, .. } => member_name,
        }
    }
}

pub(super) fn normalize_target_path(
    raw: Option<&str>,
) -> Result<(String, Vec<String>), SecurityError> {
    let raw = raw.unwrap_or("").trim().replace('\\', "/");
    if raw.starts_with('/') || raw.as_bytes().get(1) == Some(&b':') || raw.contains('\0') {
        return Err(SecurityError::Validation(format!(
            "{ERROR_TARGET_INVALID}: target_path must be workspace-relative"
        )));
    }
    let mut segments = Vec::new();
    for segment in raw.split('/') {
        match segment {
            "" | "." => continue,
            ".." => {
                return Err(SecurityError::Validation(format!(
                    "{ERROR_TARGET_INVALID}: parent traversal is forbidden"
                )));
            }
            _ if segment.contains(':') => {
                return Err(SecurityError::Validation(format!(
                    "{ERROR_TARGET_INVALID}: member aliases must use member_id"
                )));
            }
            _ => segments.push(segment.to_string()),
        }
    }
    Ok((segments.join("/"), segments))
}

pub(super) fn scope_segments(target_segments: &[String], target_is_directory: bool) -> &[String] {
    if target_is_directory || target_segments.is_empty() {
        target_segments
    } else {
        &target_segments[..target_segments.len() - 1]
    }
}

pub(super) fn relative_rule_path(scope_segments: &[String], candidate: &str) -> String {
    if scope_segments.is_empty() {
        candidate.to_string()
    } else {
        format!("{}/{}", scope_segments.join("/"), candidate)
    }
}

pub(super) fn scope_root(scope_segments: &[String]) -> String {
    if scope_segments.is_empty() {
        ".".to_string()
    } else {
        scope_segments.join("/")
    }
}

fn source_kind(candidate: &str, depth: usize) -> &'static str {
    if candidate
        .strip_prefix(LEGACY_RULE_DIR)
        .is_some_and(|rest| rest.starts_with('/'))
    {
        "stabledge"
    } else if depth == 0 {
        "workspace_root"
    } else {
        "workspace_nested"
    }
}

pub(super) fn instruction_entry(
    candidate: Candidate,
    relative_path: String,
    scope_root: String,
    depth: usize,
    bytes: Vec<u8>,
) -> Result<ProjectInstructionEntry, SecurityError> {
    if bytes.len() > MAX_BYTES {
        return Err(SecurityError::Validation(format!(
            "{ERROR_FILE_TOO_LARGE}: file exceeds {MAX_BYTES} bytes"
        )));
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| SecurityError::Validation("项目 Agent 规则必须是 UTF-8 文本".to_string()))?;
    let content_hash = format!("sha256:{:x}", Sha256::digest(content.as_bytes()));
    Ok(ProjectInstructionEntry {
        byte_count: content.len(),
        content,
        relative_path,
        source_kind: source_kind(&candidate.path, depth).to_string(),
        scope_root,
        depth,
        content_hash,
        deprecated_source: candidate.deprecated,
    })
}

fn update_hash_field(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_be_bytes());
    hasher.update(value.as_bytes());
}

pub(super) fn combined_fingerprint(
    member_id: &str,
    target_path: &str,
    entries: &[ProjectInstructionEntry],
) -> String {
    let mut hasher = Sha256::new();
    update_hash_field(&mut hasher, "stabledge-project-instructions-v1");
    update_hash_field(&mut hasher, member_id);
    update_hash_field(&mut hasher, target_path);
    for entry in entries {
        update_hash_field(&mut hasher, &entry.relative_path);
        update_hash_field(&mut hasher, &entry.source_kind);
        update_hash_field(&mut hasher, &entry.scope_root);
        update_hash_field(&mut hasher, &entry.depth.to_string());
        update_hash_field(&mut hasher, &entry.content_hash);
        update_hash_field(&mut hasher, if entry.deprecated_source { "1" } else { "0" });
    }
    format!("sha256:{:x}", hasher.finalize())
}

pub(super) fn ruleset_revision(member_id: &str, entries: &[ProjectInstructionEntry]) -> String {
    let mut hasher = Sha256::new();
    update_hash_field(&mut hasher, "stabledge-project-instruction-ruleset-v1");
    update_hash_field(&mut hasher, member_id);
    for entry in entries {
        update_hash_field(&mut hasher, &entry.relative_path);
        update_hash_field(&mut hasher, &entry.source_kind);
        update_hash_field(&mut hasher, &entry.scope_root);
        update_hash_field(&mut hasher, &entry.depth.to_string());
        update_hash_field(&mut hasher, &entry.content_hash);
        update_hash_field(&mut hasher, if entry.deprecated_source { "1" } else { "0" });
    }
    format!("sha256:{:x}", hasher.finalize())
}

pub(super) fn response(
    member: &ProjectMemberRoot,
    target_path: String,
    entries: Vec<ProjectInstructionEntry>,
) -> Result<ProjectInstructionsResponse, SecurityError> {
    if entries.is_empty() {
        return Ok(empty_response(
            member.member_id(),
            member.member_name(),
            target_path,
        ));
    }
    let content = entries
        .iter()
        .map(|entry| entry.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let byte_count = content.len();
    if byte_count > MAX_BYTES {
        return Err(SecurityError::Validation(format!(
            "{ERROR_CHAIN_TOO_LARGE}: combined chain exceeds {MAX_BYTES} bytes"
        )));
    }
    let fingerprint = combined_fingerprint(member.member_id(), &target_path, &entries);
    let ruleset_revision = ruleset_revision(member.member_id(), &entries);
    let deepest = entries.last().expect("non-empty entries");
    Ok(ProjectInstructionsResponse {
        schema_version: SCHEMA_VERSION,
        configured: true,
        content,
        source_path: deepest.relative_path.clone(),
        source_kind: deepest.source_kind.clone(),
        fingerprint,
        ruleset_revision,
        byte_count,
        deprecated_source: entries.iter().any(|entry| entry.deprecated_source),
        member_id: member.member_id().to_string(),
        member_name: member.member_name().to_string(),
        target_path,
        entries,
        index_revision: String::new(),
        index_complete: true,
        index: Vec::new(),
    })
}

pub(super) fn empty_response(
    member_id: &str,
    member_name: &str,
    target_path: String,
) -> ProjectInstructionsResponse {
    ProjectInstructionsResponse {
        schema_version: SCHEMA_VERSION,
        configured: false,
        content: String::new(),
        source_path: String::new(),
        source_kind: String::new(),
        fingerprint: String::new(),
        ruleset_revision: ruleset_revision(member_id, &[]),
        byte_count: 0,
        deprecated_source: false,
        member_id: member_id.to_string(),
        member_name: member_name.to_string(),
        target_path,
        entries: Vec::new(),
        index_revision: String::new(),
        index_complete: true,
        index: Vec::new(),
    }
}
