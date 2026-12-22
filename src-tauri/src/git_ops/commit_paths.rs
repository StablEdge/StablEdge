//! 提交路径规划：前端绝对路径 → 仓库相对路径（越界拒绝），解析 porcelain 保留重命名原路径，
//! 算出需要先 `add` 的未跟踪文件与交给 `commit --only` 的完整路径。

use std::path::Path;

use crate::git_status::error::GitStatusError;

use super::sync_constants as sc;

/// porcelain 里的一条记录（路径相对仓库根）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct StatusEntry {
    pub x: u8,
    pub y: u8,
    pub path: String,
    /// 重命名 / 复制的原路径。
    pub origin: Option<String>,
}

fn normalize(raw: &str) -> String {
    let raw = raw
        .strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(raw);
    raw.replace('\\', "/").trim_end_matches('/').to_string()
}

fn same_prefix(path: &str, root: &str) -> bool {
    if cfg!(windows) {
        path.to_lowercase().starts_with(&root.to_lowercase())
    } else {
        path.starts_with(root)
    }
}

/// 规范化 `path` 最近的已存在祖先再拼回其余部分（文件可能已被删除）。
fn canonical_existing(path: &Path) -> Option<std::path::PathBuf> {
    let mut tail = Vec::new();
    let mut cur = path;
    loop {
        if let Ok(mut out) = cur.canonicalize() {
            out.extend(tail.iter().rev());
            return Some(out);
        }
        tail.push(cur.file_name()?);
        cur = cur.parent()?;
    }
}

/// 把前端传来的绝对路径换成相对仓库根的路径（保留原始大小写）；越界或含 `..` 时拒绝。
///
/// 文件可能已被删除，只做词法比较，不 `canonicalize`。
pub(super) fn relative_path(root: &Path, file: &str) -> Result<String, GitStatusError> {
    let invalid = || {
        GitStatusError::new(
            crate::git_status::codes::PATH_NOT_ALLOWED,
            format!("路径不在仓库内: {file}"),
        )
    };
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let candidates = [
        normalize(&root.to_string_lossy()),
        normalize(&canonical.to_string_lossy()),
    ];
    let lexical = normalize(file);
    let strip = |path: &str| {
        candidates
            .iter()
            .find(|prefix| same_prefix(path, &format!("{prefix}/")))
            .map(|prefix| path[prefix.len() + 1..].to_string())
    };
    // 词法比对不上时（macOS 的 `/var` ↔ `/private/var`、软链进来的项目目录），把文件最近的
    // 已存在祖先规范化后再比一次；含 `..` 的路径不走这条，越界判断仍按词法。
    let rel = strip(&lexical)
        .or_else(|| {
            if lexical.split('/').any(|part| part == "..") {
                return None;
            }
            canonical_existing(Path::new(file))
                .and_then(|p| strip(&normalize(&p.to_string_lossy())))
        })
        .ok_or_else(invalid)?;
    if rel.is_empty() || rel.split('/').any(|part| part == ".." || part.is_empty()) {
        return Err(invalid());
    }
    Ok(rel)
}

/// 解析 `git status --porcelain=v1 -z`，保留重命名的原路径。
pub(super) fn parse_entries(stdout: &[u8]) -> Vec<StatusEntry> {
    let fields: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    let mut entries = Vec::new();
    let mut i = 0;
    while i < fields.len() {
        let field = fields[i];
        i += 1;
        if field.len() < sc::PORCELAIN_ENTRY_MIN_LEN {
            continue;
        }
        let (x, y) = (field[0], field[1]);
        let path = String::from_utf8_lossy(&field[sc::PORCELAIN_ENTRY_MIN_LEN..]).into_owned();
        let renamed = [x, y]
            .iter()
            .any(|b| sc::PORCELAIN_RENAME_FLAGS.contains(b));
        let origin = if renamed && i < fields.len() {
            i += 1;
            Some(String::from_utf8_lossy(fields[i - 1]).into_owned())
        } else {
            None
        };
        entries.push(StatusEntry { x, y, path, origin });
    }
    entries
}

/// 按勾选路径算出：需要先 `add` 的未跟踪文件、交给 `commit --only` 的全部路径（含重命名原路径）。
pub(super) fn plan_paths(
    selected: &[String],
    entries: &[StatusEntry],
) -> (Vec<String>, Vec<String>) {
    let mut untracked = Vec::new();
    let mut all: Vec<String> = Vec::new();
    for path in selected {
        if !all.contains(path) {
            all.push(path.clone());
        }
        let Some(entry) = entries.iter().find(|e| &e.path == path) else {
            continue;
        };
        if entry.x == sc::PORCELAIN_UNTRACKED {
            untracked.push(path.clone());
        }
        if let Some(origin) = &entry.origin {
            if !all.contains(origin) {
                all.push(origin.clone());
            }
        }
    }
    (untracked, all)
}
