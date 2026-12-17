//! 设置页的项目规则管理：列出项目内全部规则文件，查看，直接编辑 `AGENTS.md` /
//! `AGENTS.override.md`。
//!
//! 与规则提案（agent 发起、用户在卡片审批）是两条入口：这里只能由前端调用，写入沿用
//! 提案的路径校验与原子写，保存时比对读取时的内容哈希；同一文件的待审提案因哈希变化自动失效。

mod candidates;
mod local;
mod remote;
#[cfg(test)]
mod tests;

use crate::remote::ConnectionManager;
use crate::security::rule_proposal::constants::{
    FORMAL_FILE_NAMES, LEGACY_RULE_DIR, MAX_CONTENT_BYTES,
};
use crate::storage::db::constants::{WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH};
use crate::storage::db::{members_list, open_user_db, workspace_get};
use candidates::{directory_candidate, into_rule_files, legacy_candidate, listed_candidate};
use serde::Serialize;
use specta::Type;
use std::path::{Path, PathBuf};

pub const ERROR_CONFLICT: &str = "PROJECT_RULES_CONFLICT";
pub const ERROR_READONLY: &str = "PROJECT_RULES_READONLY";
pub const ERROR_INVALID: &str = "PROJECT_RULES_INVALID";
pub const ERROR_UNAVAILABLE: &str = "PROJECT_RULES_UNAVAILABLE";

const MAX_DIRECTORIES: usize = 20_000;
const MAX_RULE_FILES: usize = 512;
/// 旧版项目规则目录。退役：最早 0.5.0 降为只读并提示迁到 `AGENTS.md`。
const LEGACY_DIR: &str = LEGACY_RULE_DIR;
const IGNORED_DIRECTORIES: [&str; 9] = [
    ".git",
    ".cache",
    ".next",
    ".venv",
    "build",
    "dist",
    "node_modules",
    "target",
    "venv",
];

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuleFile {
    pub member_id: String,
    pub member_name: String,
    /// 相对成员根，`/` 分隔。
    pub relative_path: String,
    /// 规则作用的目录（相对成员根，根目录为空串）。
    pub scope_root: String,
    /// 旧名：只读，建议改名为 `AGENTS.md`。含非规范拼写（如 `agents.md`）、
    /// `.stabledge/AGENTS.md`，以及已不再加载的 `AGENT.md` / `agent.md`（永远 `effective = false`）。
    pub deprecated: bool,
    pub editable: bool,
    /// 该目录内实际生效的那一个（同目录只有一个生效；空文件与已退役旧名不生效）。
    pub effective: bool,
    pub byte_count: u32,
    pub content_hash: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuleMember {
    pub member_id: String,
    pub member_name: String,
    pub remote: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuleFileList {
    pub members: Vec<RuleMember>,
    pub files: Vec<RuleFile>,
    /// 目录过多、被忽略目录或无法读取时为 false。
    pub complete: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuleFileContent {
    pub exists: bool,
    pub content: String,
    pub content_hash: String,
}

#[derive(Debug, Clone)]
pub enum RuleRoot {
    Local(PathBuf),
    Remote { profile_id: String, root: String },
}

#[derive(Debug, Clone)]
pub struct RuleMemberRoot {
    pub id: String,
    pub name: String,
    pub root: RuleRoot,
}

/// 扫描到的一个目录：相对段 + 目录内出现的候选文件名（实际大小写）。
struct FoundFile {
    scope: Vec<String>,
    relative_path: String,
    rank: usize,
    deprecated: bool,
    editable: bool,
    /// 已退役旧名：只列出提示改名，不参与生效判定。
    retired: bool,
    bytes: Vec<u8>,
}

fn ignored_directory(name: &str) -> bool {
    IGNORED_DIRECTORIES
        .iter()
        .any(|candidate| name.eq_ignore_ascii_case(candidate))
}

fn join_relative(scope: &[String], name: &str) -> String {
    let mut parts = scope.to_vec();
    parts.push(name.to_string());
    parts.join("/")
}

/// 编辑目标只允许规范相对路径下的 `AGENTS.md` / `AGENTS.override.md`，且不在 `.stabledge/`、`.git/` 内。
fn check_editable(relative_path: &str) -> Result<(), String> {
    let normalized = relative_path.replace('\\', "/");
    let name = normalized.rsplit('/').next().unwrap_or("");
    let protected = normalized
        .split('/')
        .any(|segment| matches!(segment, ".git" | LEGACY_DIR));
    // 写入目标必须是精确拼写；识别时大小写不敏感，但这里只接受规范名。
    if !FORMAL_FILE_NAMES.contains(&name) || protected {
        return Err(format!(
            "{ERROR_READONLY}: only AGENTS.md and AGENTS.override.md can be edited here"
        ));
    }
    Ok(())
}

/// 读取目标：规范相对路径，且文件名是列表里会出现的候选（旧名与已退役名只读但可查看）。
fn check_readable(relative_path: &str) -> Result<Vec<String>, String> {
    let normalized = relative_path.replace('\\', "/");
    let segments: Vec<String> = normalized.split('/').map(str::to_string).collect();
    let invalid = normalized.contains(':')
        || segments
            .iter()
            .any(|segment| segment.is_empty() || matches!(segment.as_str(), "." | ".."));
    let name = segments.last().map(String::as_str).unwrap_or("");
    let legacy =
        segments.len() == 2 && segments[0] == LEGACY_DIR && legacy_candidate(name).is_some();
    let protected = segments
        .iter()
        .any(|segment| matches!(segment.as_str(), ".git" | LEGACY_DIR));
    let nested = directory_candidate(name).is_some() && !protected;
    if invalid || !(nested || legacy) {
        return Err(format!("{ERROR_INVALID}: not a project rule file"));
    }
    Ok(segments)
}

fn check_size(content: &str) -> Result<(), String> {
    if content.len() > MAX_CONTENT_BYTES {
        return Err(format!(
            "{ERROR_INVALID}: rule file exceeds {MAX_CONTENT_BYTES} bytes"
        ));
    }
    Ok(())
}

/// 工作区 → 规则根：单项目一个根，联调组每个成员一个根。
pub fn members_for_workspace(
    user_root: &Path,
    workspace_uuid: &str,
) -> Result<Vec<RuleMemberRoot>, String> {
    let unavailable = |error: rusqlite::Error| format!("{ERROR_UNAVAILABLE}: {error}");
    let conn = open_user_db(user_root).map_err(unavailable)?;
    let row = workspace_get(&conn, workspace_uuid)
        .map_err(unavailable)?
        .ok_or_else(|| format!("{ERROR_INVALID}: unknown project"))?;
    let root_of = |kind: &str, path: &Path, profile: Option<String>| -> Result<RuleRoot, String> {
        if kind == WORKSPACE_KIND_SSH {
            let profile_id =
                profile.ok_or_else(|| format!("{ERROR_INVALID}: SSH project has no profile"))?;
            Ok(RuleRoot::Remote {
                profile_id,
                root: path.to_string_lossy().to_string(),
            })
        } else {
            Ok(RuleRoot::Local(path.to_path_buf()))
        }
    };
    if row.kind != WORKSPACE_KIND_COMPOSITE {
        return Ok(vec![RuleMemberRoot {
            id: row.uuid.clone(),
            name: row.name.clone(),
            root: root_of(&row.kind, &row.path, row.ssh_profile_id.clone())?,
        }]);
    }
    let mut members = Vec::new();
    for member in members_list(&conn, workspace_uuid).map_err(unavailable)? {
        let workspace = workspace_get(&conn, &member.member_uuid)
            .map_err(unavailable)?
            .ok_or_else(|| format!("{ERROR_INVALID}: composite member missing"))?;
        members.push(RuleMemberRoot {
            id: member.member_uuid,
            name: member.member_name,
            root: root_of(
                &workspace.kind,
                &member.member_path,
                workspace.ssh_profile_id,
            )?,
        });
    }
    Ok(members)
}

fn select_member<'a>(
    members: &'a [RuleMemberRoot],
    member_id: &str,
) -> Result<&'a RuleMemberRoot, String> {
    members
        .iter()
        .find(|member| member.id == member_id)
        .ok_or_else(|| format!("{ERROR_INVALID}: unknown project member"))
}

pub async fn list(remote: &ConnectionManager, members: &[RuleMemberRoot]) -> RuleFileList {
    let mut files = Vec::new();
    let mut complete = true;
    for member in members {
        let scanned = match &member.root {
            RuleRoot::Local(root) => local::scan(root).await,
            RuleRoot::Remote { profile_id, root } => remote::scan(remote, profile_id, root).await,
        };
        match scanned {
            Ok((found, member_complete)) => {
                complete &= member_complete;
                files.extend(into_rule_files(member, found));
            }
            Err(error) => {
                complete = false;
                tracing::warn!(member_id = %member.id, %error, "project rules scan failed");
            }
        }
    }
    RuleFileList {
        members: members
            .iter()
            .map(|member| RuleMember {
                member_id: member.id.clone(),
                member_name: member.name.clone(),
                remote: matches!(member.root, RuleRoot::Remote { .. }),
            })
            .collect(),
        files,
        complete,
    }
}

pub async fn read(
    remote: &ConnectionManager,
    members: &[RuleMemberRoot],
    member_id: &str,
    relative_path: &str,
) -> Result<RuleFileContent, String> {
    let segments = check_readable(relative_path)?;
    let (exists, content) = match &select_member(members, member_id)?.root {
        RuleRoot::Local(root) => local::read(root, &segments)?,
        RuleRoot::Remote { profile_id, root } => {
            remote::read(remote, profile_id, root, &segments).await?
        }
    };
    Ok(RuleFileContent {
        exists,
        content_hash: crate::security::rule_proposal::io::content_hash(content.as_bytes()),
        content,
    })
}

/// 保存规则文件。`expected_hash = None` 表示新建（文件必须还不存在）。
pub async fn write(
    remote: &ConnectionManager,
    members: &[RuleMemberRoot],
    member_id: &str,
    relative_path: &str,
    content: &str,
    expected_hash: Option<&str>,
) -> Result<RuleFileContent, String> {
    check_editable(relative_path)?;
    check_size(content)?;
    let empty_hash = crate::security::rule_proposal::io::content_hash(b"");
    let (expected_exists, expected_hash) = match expected_hash {
        Some(hash) => (true, hash.to_string()),
        None => (false, empty_hash),
    };
    match &select_member(members, member_id)?.root {
        RuleRoot::Local(root) => local::write(
            root,
            relative_path,
            content,
            expected_exists,
            &expected_hash,
        )?,
        RuleRoot::Remote { profile_id, root } => {
            remote::write(
                remote,
                profile_id,
                root,
                relative_path,
                content,
                expected_exists,
                &expected_hash,
            )
            .await?
        }
    }
    Ok(RuleFileContent {
        exists: true,
        content_hash: crate::security::rule_proposal::io::content_hash(content.as_bytes()),
        content: content.to_string(),
    })
}
