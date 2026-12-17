use super::constants::{ERROR_APPLY_FAILED, ERROR_SCOPE_INVALID, FORMAL_FILE_NAMES, HASH_PREFIX};
// 写保护与加载共用同一名单，判定见 `names.rs`。
pub use super::names::is_project_instructions_path;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn content_hash(content: &[u8]) -> String {
    format!("{HASH_PREFIX}{:x}", Sha256::digest(content))
}

pub fn unified_diff(target_path: &str, before: &str, after: &str) -> String {
    let before_lines = before.lines().count();
    let after_lines = after.lines().count();
    let mut output = format!(
        "--- a/{target_path}\n+++ b/{target_path}\n@@ -1,{before_lines} +1,{after_lines} @@\n"
    );
    for line in before.lines() {
        output.push('-');
        output.push_str(line);
        output.push('\n');
    }
    for line in after.lines() {
        output.push('+');
        output.push_str(line);
        output.push('\n');
    }
    output
}

pub fn validated_relative_target(root: &Path, relative_target: &str) -> Result<PathBuf, String> {
    let normalized = relative_target.replace('\\', "/");
    let relative = Path::new(&normalized);
    if relative.is_absolute()
        || normalized.contains(':')
        || relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target must be a normalized relative path"
        ));
    }
    let file_name = relative
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if !FORMAL_FILE_NAMES.contains(&file_name) {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target filename must be AGENTS.md or AGENTS.override.md"
        ));
    }
    if relative
        .components()
        .any(|component| matches!(component.as_os_str().to_str(), Some(".git" | ".stabledge")))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target is inside a protected directory"
        ));
    }
    let canonical_root = root
        .canonicalize()
        .map_err(|_| format!("{ERROR_SCOPE_INVALID}: workspace root unavailable"))?;
    let target = canonical_root.join(relative);
    let parent = target
        .parent()
        .ok_or_else(|| format!("{ERROR_SCOPE_INVALID}: target has no parent"))?;
    let canonical_parent = parent
        .canonicalize()
        .map_err(|_| format!("{ERROR_SCOPE_INVALID}: target parent must already exist"))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(format!("{ERROR_SCOPE_INVALID}: target escaped workspace"));
    }
    let relative_parent = canonical_parent
        .strip_prefix(&canonical_root)
        .map_err(|_| format!("{ERROR_SCOPE_INVALID}: target escaped workspace"))?;
    let mut cursor = canonical_root.clone();
    for segment in relative_parent.components() {
        cursor.push(segment);
        let metadata = std::fs::symlink_metadata(&cursor)
            .map_err(|_| format!("{ERROR_SCOPE_INVALID}: target ancestor unavailable"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(format!(
                "{ERROR_SCOPE_INVALID}: target ancestor must be a regular directory"
            ));
        }
    }
    if let Ok(metadata) = std::fs::symlink_metadata(&target) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!(
                "{ERROR_SCOPE_INVALID}: project instruction target must be a regular file"
            ));
        }
        let canonical_target = target
            .canonicalize()
            .map_err(|_| format!("{ERROR_SCOPE_INVALID}: target unavailable"))?;
        if canonical_target.parent() != Some(canonical_parent.as_path()) {
            return Err(format!("{ERROR_SCOPE_INVALID}: target escaped workspace"));
        }
    }
    Ok(target)
}

pub fn read_target(path: &Path) -> Result<(bool, String), String> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(|content| (true, content))
            .map_err(|_| format!("{ERROR_SCOPE_INVALID}: AGENTS.md must be UTF-8")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok((false, String::new())),
        Err(error) => Err(format!("{ERROR_SCOPE_INVALID}: read target: {error}")),
    }
}

pub fn current_matches(
    path: &Path,
    expected_exists: bool,
    expected_hash: &str,
) -> Result<bool, String> {
    let (exists, content) = read_target(path)?;
    Ok(exists == expected_exists && content_hash(content.as_bytes()) == expected_hash)
}

pub fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{ERROR_APPLY_FAILED}: target has no parent"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: stage write: {error}"))?;
    temporary
        .write_all(content.as_bytes())
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: write stage: {error}"))?;
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: sync stage: {error}"))?;
    replace_file(temporary.path(), path)
}

#[cfg(not(target_os = "windows"))]
fn replace_file(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(source, destination)
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: publish: {error}"))
}

#[cfg(target_os = "windows")]
fn replace_file(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let destination = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(format!("{ERROR_APPLY_FAILED}: publish"))
    } else {
        Ok(())
    }
}

pub fn restore(
    path: &Path,
    tracked: bool,
    before_exists: bool,
    content: &str,
) -> Result<(), String> {
    if tracked || before_exists {
        atomic_write(path, content)
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!(
                "{ERROR_APPLY_FAILED}: remove untracked target: {error}"
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct HashVectors {
        algorithm: String,
        vectors: Vec<HashVector>,
    }

    #[derive(Deserialize)]
    struct HashVector {
        name: String,
        content: String,
        hash: String,
    }

    #[test]
    fn hash_vector_matches_cross_language_contract() {
        let vectors: HashVectors = serde_json::from_str(include_str!(
            "../../../../protocol/rule-proposal-v1/hash-vectors.json"
        ))
        .unwrap();
        assert_eq!(vectors.algorithm, "sha256:utf8:v1");
        for vector in vectors.vectors {
            assert!(!vector.name.is_empty());
            assert_eq!(content_hash(vector.content.as_bytes()), vector.hash);
        }
    }

    #[test]
    fn unified_diff_has_stable_headers() {
        let diff = unified_diff("services/api/AGENTS.md", "old\n", "new\n");
        assert!(diff.starts_with(
            "--- a/services/api/AGENTS.md\n+++ b/services/api/AGENTS.md\n@@ -1,1 +1,1 @@\n"
        ));
        assert!(diff.contains("-old\n+new\n"));
    }

    #[test]
    fn generic_write_guard_recognizes_standard_instruction_files() {
        assert!(is_project_instructions_path("AGENTS.md"));
        assert!(is_project_instructions_path("./agents.md"));
        assert!(is_project_instructions_path(r"C:\repo\AGENTS.md"));
        assert!(is_project_instructions_path(
            "services/api/AGENTS.override.md"
        ));
        // 旧名已退役：不再受保护，Agent 可用普通文件工具写入。
        assert!(!is_project_instructions_path("AGENT.md"));
        assert!(!is_project_instructions_path(".stabledge/agent.md"));
        assert!(!is_project_instructions_path("rules.md"));
    }
}
