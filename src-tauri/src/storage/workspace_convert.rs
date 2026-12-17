//! 把含多个独立 Git 仓库的 local 工作区原地转换为联调组。
//!
//! 检测只看工作区根与**直接子目录**自己的 `.git`，不递归、不穿透祖先。
//! 转换保留原 `workspace.uuid`，已有对话无需改绑。

use super::db::constants::{
    COMPOSITE_MAX_MEMBERS, COMPOSITE_MIN_MEMBERS, STABLEDGE_DATA_DIR, WORKSPACE_KIND_COMPOSITE,
    WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH,
};
use super::db::{
    member_insert, open_user_db, workspace_get, workspace_set_kind_and_path, WorkspaceMemberRow,
    WorkspaceRow,
};
use super::workspace_composite::{validate_member_name, CompositeMemberSpec};
use super::workspace_marker::{read_marker, write_marker};
use super::workspace_ops::register_workspace;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const SKIP_DIR_NAMES: &[&str] = &[
    "node_modules",
    "vendor",
    "dist",
    "build",
    "target",
    ".git",
    ".stabledge",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    ".next",
    "coverage",
    "out",
];

/// 检测到的独立 Git 仓库候选。
#[derive(Debug, Clone)]
pub struct NestedGitCandidate {
    pub path: PathBuf,
    pub name: String,
    pub is_workspace_root: bool,
    pub already_registered: bool,
    pub workspace_uuid: Option<String>,
}

/// 嵌套仓库检测结果（只读，供用户确认）。
#[derive(Debug, Clone)]
pub struct NestedGitDetection {
    pub workspace_uuid: String,
    pub workspace_path: PathBuf,
    pub workspace_name: String,
    pub parent_is_git_repo: bool,
    pub candidates: Vec<NestedGitCandidate>,
    pub can_convert: bool,
    pub reason: Option<String>,
}

/// 转换时的成员声明（按 path，尚未登记的子仓会先 register）。
#[derive(Debug, Clone)]
pub struct ConvertMemberSpec {
    pub path: PathBuf,
    pub name: Option<String>,
    pub role_description: String,
}

fn invalid(reason: impl Into<String>) -> String {
    reason.into()
}

fn has_git_marker(dir: &Path) -> bool {
    std::fs::symlink_metadata(dir.join(".git")).is_ok()
}

fn skip_dir_name(name: &str) -> bool {
    SKIP_DIR_NAMES
        .iter()
        .any(|skip| name.eq_ignore_ascii_case(skip))
        || name == STABLEDGE_DATA_DIR
}

fn candidate_name(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project")
        .to_string()
}

fn lookup_registered(
    conn: &rusqlite::Connection,
    path: &Path,
) -> Result<(bool, Option<String>), String> {
    match read_marker(path) {
        Some(marker) if !marker.uuid.is_empty() => {
            match workspace_get(conn, &marker.uuid).map_err(|e| format!("lookup marker: {e}"))? {
                Some(row) => Ok((true, Some(row.uuid))),
                None => Ok((false, Some(marker.uuid))),
            }
        }
        _ => Ok((false, None)),
    }
}

/// 检测 local 工作区根与直接子目录中的独立 `.git`。
pub fn detect_nested_git(user_root: &Path, uuid: &str) -> Result<NestedGitDetection, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let row = workspace_get(&conn, uuid)
        .map_err(|e| format!("lookup workspace: {e}"))?
        .ok_or_else(|| invalid(format!("项目不存在: {uuid}")))?;

    if row.kind == WORKSPACE_KIND_COMPOSITE {
        return Ok(NestedGitDetection {
            workspace_uuid: row.uuid,
            workspace_path: row.path.clone(),
            workspace_name: row.name,
            parent_is_git_repo: false,
            candidates: Vec::new(),
            can_convert: false,
            reason: Some("已经是联调组，无需转换".into()),
        });
    }
    if row.kind == WORKSPACE_KIND_SSH {
        return Ok(NestedGitDetection {
            workspace_uuid: row.uuid,
            workspace_path: row.path.clone(),
            workspace_name: row.name,
            parent_is_git_repo: false,
            candidates: Vec::new(),
            can_convert: false,
            reason: Some("远程项目不能转换为联调组".into()),
        });
    }
    if row.kind != WORKSPACE_KIND_LOCAL {
        return Ok(NestedGitDetection {
            workspace_uuid: row.uuid,
            workspace_path: row.path.clone(),
            workspace_name: row.name,
            parent_is_git_repo: false,
            candidates: Vec::new(),
            can_convert: false,
            reason: Some(format!("项目类型 {} 不能转换", row.kind)),
        });
    }
    if !row.path.is_dir() {
        return Err(invalid(format!("工作区目录不存在: {}", row.path.display())));
    }

    let parent_is_git_repo = has_git_marker(&row.path);
    let mut candidates = Vec::new();
    if parent_is_git_repo {
        let (already_registered, workspace_uuid) = lookup_registered(&conn, &row.path)?;
        candidates.push(NestedGitCandidate {
            path: row.path.clone(),
            name: row.name.clone(),
            is_workspace_root: true,
            already_registered,
            workspace_uuid,
        });
    }

    let entries =
        std::fs::read_dir(&row.path).map_err(|e| invalid(format!("读取工作区目录失败: {e}")))?;
    for entry in entries {
        let entry = entry.map_err(|e| invalid(format!("读取子目录失败: {e}")))?;
        let file_type = entry
            .file_type()
            .map_err(|e| invalid(format!("读取子目录类型失败: {e}")))?;
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if skip_dir_name(&name) {
            continue;
        }
        let child = entry.path();
        if !has_git_marker(&child) {
            continue;
        }
        let (already_registered, workspace_uuid) = lookup_registered(&conn, &child)?;
        candidates.push(NestedGitCandidate {
            path: child,
            name: name.into_owned(),
            is_workspace_root: false,
            already_registered,
            workspace_uuid,
        });
    }

    let can_convert = candidates.len() >= COMPOSITE_MIN_MEMBERS;
    let reason = if candidates.len() < COMPOSITE_MIN_MEMBERS {
        Some(format!(
            "未发现足够的独立 Git 仓库（需要至少 {COMPOSITE_MIN_MEMBERS} 个）"
        ))
    } else if candidates.len() > COMPOSITE_MAX_MEMBERS {
        Some(format!(
            "发现超过 {COMPOSITE_MAX_MEMBERS} 个独立 Git 仓库，请挑选 {COMPOSITE_MIN_MEMBERS}–{COMPOSITE_MAX_MEMBERS} 个成员"
        ))
    } else {
        None
    };

    Ok(NestedGitDetection {
        workspace_uuid: row.uuid,
        workspace_path: row.path,
        workspace_name: row.name,
        parent_is_git_repo,
        candidates,
        can_convert,
        reason,
    })
}

fn canonical_or(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn is_workspace_root_or_direct_child(workspace_root: &Path, candidate: &Path) -> bool {
    let root = canonical_or(workspace_root);
    let candidate = canonical_or(candidate);
    if root == candidate {
        return true;
    }
    match candidate.parent() {
        Some(parent) => parent == root,
        None => false,
    }
}

fn register_convert_member(
    user_root: &Path,
    path: PathBuf,
    name: Option<String>,
    converting_uuid: &str,
) -> Result<WorkspaceRow, String> {
    if !path.is_dir() {
        return Err(invalid(format!("成员目录不存在: {}", path.display())));
    }
    if read_marker(&path).is_some_and(|marker| marker.uuid == converting_uuid) {
        let new_uuid = Uuid::new_v4().to_string();
        write_marker(&path, &new_uuid)?;
    }
    register_workspace(user_root, path, name)
}

/// 原地把 local 工作区转换为联调组：uuid 不变，成员按确认清单登记。
pub fn convert_local_to_composite(
    user_root: &Path,
    uuid: &str,
    specs: Vec<ConvertMemberSpec>,
) -> Result<WorkspaceRow, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let existing = workspace_get(&conn, uuid)
        .map_err(|e| format!("lookup workspace: {e}"))?
        .ok_or_else(|| invalid(format!("项目不存在: {uuid}")))?;
    if existing.kind != WORKSPACE_KIND_LOCAL {
        return Err(invalid(format!(
            "项目 '{}' 不是本地项目，无法转换为联调组",
            existing.name
        )));
    }
    if specs.len() < COMPOSITE_MIN_MEMBERS {
        return Err(invalid(format!(
            "联调组至少需要 {COMPOSITE_MIN_MEMBERS} 个成员项目"
        )));
    }
    if specs.len() > COMPOSITE_MAX_MEMBERS {
        return Err(invalid(format!(
            "联调组最多 {COMPOSITE_MAX_MEMBERS} 个成员项目"
        )));
    }

    let mut registered = Vec::with_capacity(specs.len());
    let mut seen_paths: Vec<PathBuf> = Vec::new();
    for spec in &specs {
        if !is_workspace_root_or_direct_child(&existing.path, &spec.path) {
            return Err(invalid(format!(
                "成员路径 {} 不是当前工作区根或其直接子目录",
                spec.path.display()
            )));
        }
        let canonical = canonical_or(&spec.path);
        if seen_paths.iter().any(|seen| seen == &canonical) {
            return Err(invalid(format!("成员路径重复: {}", spec.path.display())));
        }
        seen_paths.push(canonical);
        let row = register_convert_member(
            user_root,
            spec.path.clone(),
            spec.name
                .clone()
                .or_else(|| Some(candidate_name(&spec.path))),
            uuid,
        )?;
        if row.uuid == uuid {
            return Err(invalid(
                "无法把联调组自身登记为成员；请重新确认成员清单".to_string(),
            ));
        }
        registered.push((row, spec.role_description.trim().to_string()));
    }

    let member_specs: Vec<CompositeMemberSpec> = registered
        .iter()
        .map(|(row, role)| CompositeMemberSpec {
            workspace_uuid: row.uuid.clone(),
            name: Some(row.name.clone()),
            role_description: role.clone(),
        })
        .collect();
    let mut seen_names: Vec<String> = Vec::new();
    for spec in &member_specs {
        let name = spec.name.as_deref().unwrap_or("");
        validate_member_name(name)?;
        if seen_names
            .iter()
            .any(|existing_name| existing_name.eq_ignore_ascii_case(name))
        {
            return Err(invalid(format!("成员名 '{name}' 在联调组内重复")));
        }
        seen_names.push(name.to_string());
    }

    let first_path = registered[0].0.path.clone();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin convert tx: {e}"))?;
    workspace_set_kind_and_path(&tx, uuid, WORKSPACE_KIND_COMPOSITE, &first_path)
        .map_err(|e| format!("upgrade workspace kind: {e}"))?;
    for (position, (row, role)) in registered.iter().enumerate() {
        member_insert(
            &tx,
            &WorkspaceMemberRow {
                composite_uuid: uuid.to_string(),
                member_uuid: row.uuid.clone(),
                member_path: row.path.clone(),
                member_name: row.name.clone(),
                role_description: role.clone(),
                is_primary: position == 0,
                position: position as i64,
            },
        )
        .map_err(|e| format!("insert member: {e}"))?;
    }
    tx.commit().map_err(|e| format!("commit convert: {e}"))?;

    workspace_get(&conn, uuid)
        .map_err(|e| format!("reload converted workspace: {e}"))?
        .ok_or_else(|| invalid("转换后的联调组丢失".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn init_git(dir: &Path) {
        let mut cmd = std::process::Command::new("git");
        cmd.current_dir(dir).args(["init"]);
        crate::process::no_window::apply_std(&mut cmd);
        assert!(cmd.output().unwrap().status.success());
    }

    #[test]
    fn detect_nested_git_lists_root_and_direct_children() {
        let user_root = tempdir().unwrap();
        let workspace = tempdir().unwrap();
        init_git(workspace.path());
        let child_a = workspace.path().join("frontend");
        let child_b = workspace.path().join("backend");
        let skipped = workspace.path().join("node_modules").join("pkg");
        std::fs::create_dir_all(&child_a).unwrap();
        std::fs::create_dir_all(&child_b).unwrap();
        std::fs::create_dir_all(&skipped).unwrap();
        init_git(&child_a);
        init_git(&child_b);
        init_git(&skipped);

        let registered = register_workspace(
            user_root.path(),
            workspace.path().to_path_buf(),
            Some("app".into()),
        )
        .unwrap();
        let detection = detect_nested_git(user_root.path(), &registered.uuid).unwrap();
        assert!(detection.parent_is_git_repo);
        assert!(detection.can_convert);
        let names: Vec<_> = detection
            .candidates
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        assert!(names.contains(&"app"));
        assert!(names.contains(&"frontend"));
        assert!(names.contains(&"backend"));
        assert!(!names.iter().any(|name| name.contains("pkg")));
    }

    #[test]
    fn convert_local_to_composite_keeps_uuid() {
        let user_root = tempdir().unwrap();
        let workspace = tempdir().unwrap();
        init_git(workspace.path());
        let child_a = workspace.path().join("frontend");
        let child_b = workspace.path().join("backend");
        std::fs::create_dir(&child_a).unwrap();
        std::fs::create_dir(&child_b).unwrap();
        init_git(&child_a);
        init_git(&child_b);

        let registered = register_workspace(
            user_root.path(),
            workspace.path().to_path_buf(),
            Some("app".into()),
        )
        .unwrap();
        let original_uuid = registered.uuid.clone();
        let converted = convert_local_to_composite(
            user_root.path(),
            &original_uuid,
            vec![
                ConvertMemberSpec {
                    path: child_a,
                    name: Some("frontend".into()),
                    role_description: "web".into(),
                },
                ConvertMemberSpec {
                    path: child_b,
                    name: Some("backend".into()),
                    role_description: "api".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(converted.uuid, original_uuid);
        assert_eq!(converted.kind, WORKSPACE_KIND_COMPOSITE);
        let members = crate::storage::workspace_composite::composite_members(
            user_root.path(),
            &original_uuid,
        )
        .unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].member_name, "frontend");
        assert_eq!(members[1].member_name, "backend");
    }

    #[test]
    fn convert_parent_member_keeps_composite_uuid_and_rewrites_marker() {
        let user_root = tempdir().unwrap();
        let workspace = tempdir().unwrap();
        init_git(workspace.path());
        let child = workspace.path().join("frontend");
        std::fs::create_dir(&child).unwrap();
        init_git(&child);

        let registered = register_workspace(
            user_root.path(),
            workspace.path().to_path_buf(),
            Some("app".into()),
        )
        .unwrap();
        let original_uuid = registered.uuid.clone();
        let converted = convert_local_to_composite(
            user_root.path(),
            &original_uuid,
            vec![
                ConvertMemberSpec {
                    path: workspace.path().to_path_buf(),
                    name: Some("app".into()),
                    role_description: "root".into(),
                },
                ConvertMemberSpec {
                    path: child,
                    name: Some("frontend".into()),
                    role_description: "web".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(converted.uuid, original_uuid);
        assert_eq!(converted.kind, WORKSPACE_KIND_COMPOSITE);
        let parent_marker =
            crate::storage::workspace_marker::read_marker(workspace.path()).unwrap();
        assert_ne!(parent_marker.uuid, original_uuid);
        let members = crate::storage::workspace_composite::composite_members(
            user_root.path(),
            &original_uuid,
        )
        .unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].member_uuid, parent_marker.uuid);
        assert_ne!(members[0].member_uuid, original_uuid);
    }
}
