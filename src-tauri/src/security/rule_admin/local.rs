use super::{
    ignored_directory, join_relative, listed_candidate, FoundFile, ERROR_CONFLICT, ERROR_INVALID,
    LEGACY_DIR, MAX_DIRECTORIES, MAX_RULE_FILES,
};
use crate::security::rule_proposal::constants::MAX_CONTENT_BYTES;
use crate::security::rule_proposal::io;
use std::path::{Path, PathBuf};

fn regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.is_file() && !meta.file_type().is_symlink())
        .unwrap_or(false)
}

/// 读目录内的规则候选；超过上限的文件不读正文，整次扫描标记为不完整。
fn collect(
    directory: &Path,
    scope: &[String],
    legacy: bool,
    found: &mut Vec<FoundFile>,
    complete: &mut bool,
) {
    let Ok(read_dir) = std::fs::read_dir(directory) else {
        *complete = false;
        return;
    };
    for child in read_dir.flatten() {
        let name = child.file_name().to_string_lossy().into_owned();
        let Some(kind) = listed_candidate(scope, &name, legacy) else {
            continue;
        };
        let path = child.path();
        if !regular_file(&path) {
            continue;
        }
        let bytes = match std::fs::metadata(&path) {
            Ok(meta) if meta.len() as usize <= MAX_CONTENT_BYTES => {
                std::fs::read(&path).unwrap_or_default()
            }
            _ => {
                *complete = false;
                continue;
            }
        };
        let relative_path = if legacy {
            format!("{LEGACY_DIR}/{name}")
        } else {
            join_relative(scope, &name)
        };
        found.push(FoundFile {
            scope: scope.to_vec(),
            relative_path,
            rank: kind.rank,
            deprecated: kind.deprecated,
            editable: !kind.deprecated,
            retired: kind.retired,
            bytes,
        });
    }
}

pub(super) async fn scan(root: &Path) -> Result<(Vec<FoundFile>, bool), String> {
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || scan_blocking(&root))
        .await
        .map_err(|error| format!("{ERROR_INVALID}: scan task: {error}"))?
}

fn scan_blocking(root: &Path) -> Result<(Vec<FoundFile>, bool), String> {
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("{ERROR_INVALID}: project root unavailable: {error}"))?;
    let mut stack: Vec<(PathBuf, Vec<String>)> = vec![(canonical_root.clone(), Vec::new())];
    let mut found = Vec::new();
    let mut complete = true;
    let mut visited = 0usize;
    while let Some((directory, scope)) = stack.pop() {
        if visited >= MAX_DIRECTORIES || found.len() >= MAX_RULE_FILES {
            complete = false;
            break;
        }
        visited += 1;
        collect(&directory, &scope, false, &mut found, &mut complete);
        if scope.is_empty() {
            let legacy = directory.join(LEGACY_DIR);
            if std::fs::symlink_metadata(&legacy).is_ok_and(|meta| meta.is_dir()) {
                collect(&legacy, &scope, true, &mut found, &mut complete);
            }
        }
        let Ok(read_dir) = std::fs::read_dir(&directory) else {
            complete = false;
            continue;
        };
        let mut children = Vec::new();
        for child in read_dir.flatten() {
            let name = child.file_name().to_string_lossy().into_owned();
            let Ok(meta) = std::fs::symlink_metadata(child.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() || name == LEGACY_DIR {
                continue;
            }
            if ignored_directory(&name) {
                continue;
            }
            let mut child_scope = scope.clone();
            child_scope.push(name);
            children.push((child.path(), child_scope));
        }
        children.sort_by(|a, b| b.1.cmp(&a.1));
        stack.extend(children);
    }
    Ok((found, complete))
}

pub(super) fn read(root: &Path, segments: &[String]) -> Result<(bool, String), String> {
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("{ERROR_INVALID}: project root unavailable: {error}"))?;
    let target = segments
        .iter()
        .fold(canonical_root.clone(), |path, segment| path.join(segment));
    match std::fs::symlink_metadata(&target) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((false, String::new()));
        }
        Err(error) => return Err(format!("{ERROR_INVALID}: {error}")),
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
            return Err(format!("{ERROR_INVALID}: rule file must be a regular file"));
        }
        Ok(meta) if meta.len() as usize > MAX_CONTENT_BYTES => {
            return Err(format!(
                "{ERROR_INVALID}: rule file exceeds {MAX_CONTENT_BYTES} bytes"
            ));
        }
        Ok(_) => {}
    }
    let canonical = target
        .canonicalize()
        .map_err(|error| format!("{ERROR_INVALID}: {error}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err(format!("{ERROR_INVALID}: rule file escaped the project"));
    }
    io::read_target(&canonical)
}

pub(super) fn write(
    root: &Path,
    relative_path: &str,
    content: &str,
    expected_exists: bool,
    expected_hash: &str,
) -> Result<(), String> {
    let target = io::validated_relative_target(root, relative_path)?;
    if !io::current_matches(&target, expected_exists, expected_hash)? {
        return Err(format!(
            "{ERROR_CONFLICT}: the file changed after it was opened"
        ));
    }
    io::atomic_write(&target, content)
}
