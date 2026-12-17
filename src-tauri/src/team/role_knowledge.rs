//! 角色私有资料：`<user_root>/team/roles/<角色 id>/knowledge/` 里的文件，在角色编辑器里上传和删除。
//!
//! 检索与阅读在 sidecar（`role_knowledge` 工具），它把解析结果写进旁边的 `knowledge.index.json`；
//! 宿主列文件时只从索引里读「读不读得出文字」，读不到或文件已变就当作还没解析。
//! 不进现有知识库，也不建向量索引。

use super::codes::*;
use super::constants::{
    ID_MAX_CHARS, KNOWLEDGE_DIR, KNOWLEDGE_FILES_MAX, KNOWLEDGE_FILE_MAX_BYTES,
    KNOWLEDGE_INDEX_FILE, KNOWLEDGE_TOTAL_MAX_BYTES, ROLE_DATA_DIR,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeFile {
    pub name: String,
    pub size: i64,
    pub modified_at: i64,
    /// sidecar 解析过且文件没变时才有值；`false` 表示读不出文字（如扫描件）。
    pub readable: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeListing {
    /// 资料文件夹的绝对路径，界面「在文件夹中显示」用。
    pub dir: String,
    /// 按文件名。
    pub files: Vec<KnowledgeFile>,
    pub total_bytes: i64,
    pub max_files: u32,
    pub max_file_bytes: i64,
    pub max_total_bytes: i64,
}

#[derive(Deserialize)]
struct IndexEntry {
    size: u64,
    readable: bool,
}

#[derive(Deserialize, Default)]
struct KnowledgeIndex {
    #[serde(default)]
    files: HashMap<String, IndexEntry>,
}

/// 角色 id 会拼进路径，只认字母、数字、`-` 与 `_`。
pub fn role_dir(user_root: &Path, role_id: &str) -> Result<PathBuf, TeamError> {
    let valid = !role_id.is_empty()
        && role_id.len() <= ID_MAX_CHARS
        && role_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "角色 id 不合法"));
    }
    Ok(user_root.join(ROLE_DATA_DIR).join(role_id))
}

/// 只认单纯的文件名，不能带目录；点开头的留给复制中的临时文件。
fn checked_name(name: &str) -> Result<&str, TeamError> {
    let plain = !name.trim().is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name);
    if plain {
        Ok(name)
    } else {
        Err(TeamError::new(TEAM_INVALID_INPUT, "文件名不合法"))
    }
}

fn io_error(step: &str, error: std::io::Error) -> TeamError {
    TeamError::new(TEAM_STORE_FAILED, format!("资料{step}失败：{error}"))
}

fn read_index(role_dir: &Path) -> KnowledgeIndex {
    std::fs::read_to_string(role_dir.join(KNOWLEDGE_INDEX_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

pub fn list_files(user_root: &Path, role_id: &str) -> Result<KnowledgeListing, TeamError> {
    let role_dir = role_dir(user_root, role_id)?;
    let dir = role_dir.join(KNOWLEDGE_DIR);
    let index = read_index(&role_dir);
    let mut files = Vec::new();
    if dir.is_dir() {
        for entry in std::fs::read_dir(&dir).map_err(|e| io_error("读取", e))? {
            let entry = entry.map_err(|e| io_error("读取", e))?;
            let meta = entry.metadata().map_err(|e| io_error("读取", e))?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !meta.is_file() || name.starts_with('.') {
                continue;
            }
            let readable = index
                .files
                .get(&name)
                .filter(|indexed| indexed.size == meta.len())
                .map(|indexed| indexed.readable);
            files.push(KnowledgeFile {
                name,
                size: meta.len() as i64,
                modified_at: modified_ms(&meta),
                readable,
            });
        }
    }
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(KnowledgeListing {
        dir: dir.to_string_lossy().into_owned(),
        total_bytes: files.iter().map(|file| file.size).sum(),
        files,
        max_files: KNOWLEDGE_FILES_MAX as u32,
        max_file_bytes: KNOWLEDGE_FILE_MAX_BYTES as i64,
        max_total_bytes: KNOWLEDGE_TOTAL_MAX_BYTES as i64,
    })
}

/// 复制用户选的文件进来，同名的覆盖。先整体检查上限，有一个不合格就一个都不复制。
pub fn import_files(user_root: &Path, role_id: &str, sources: &[PathBuf]) -> Result<(), TeamError> {
    let listing = list_files(user_root, role_id)?;
    let existing: HashMap<&str, u64> = listing
        .files
        .iter()
        .map(|file| (file.name.as_str(), file.size as u64))
        .collect();
    let mut incoming: HashMap<String, (&PathBuf, u64)> = HashMap::new();
    for source in sources {
        let meta = std::fs::metadata(source).map_err(|e| io_error("读取", e))?;
        if !meta.is_file() {
            return Err(TeamError::new(
                TEAM_INVALID_INPUT,
                "只能上传文件，不能上传文件夹",
            ));
        }
        if meta.len() > KNOWLEDGE_FILE_MAX_BYTES {
            return Err(TeamError::new(TEAM_KNOWLEDGE_TOO_LARGE, "单个文件太大"));
        }
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| TeamError::new(TEAM_INVALID_INPUT, "文件名不合法"))?;
        incoming.insert(checked_name(name)?.to_owned(), (source, meta.len()));
    }
    let replaced: u64 = incoming
        .keys()
        .filter_map(|name| existing.get(name.as_str()))
        .sum();
    let added: u64 = incoming.values().map(|(_, size)| size).sum();
    let count = existing.len()
        + incoming
            .keys()
            .filter(|name| !existing.contains_key(name.as_str()))
            .count();
    if count > KNOWLEDGE_FILES_MAX {
        return Err(TeamError::new(TEAM_KNOWLEDGE_FULL, "资料文件数超过上限"));
    }
    if listing.total_bytes as u64 - replaced + added > KNOWLEDGE_TOTAL_MAX_BYTES {
        return Err(TeamError::new(TEAM_KNOWLEDGE_FULL, "资料总量超过上限"));
    }
    let dir = PathBuf::from(&listing.dir);
    std::fs::create_dir_all(&dir).map_err(|e| io_error("保存", e))?;
    for (name, (source, _)) in incoming {
        let partial = dir.join(format!(".{name}.partial"));
        std::fs::copy(source, &partial).map_err(|e| io_error("保存", e))?;
        std::fs::rename(&partial, dir.join(&name)).map_err(|e| io_error("保存", e))?;
    }
    Ok(())
}

pub fn delete_file(user_root: &Path, role_id: &str, name: &str) -> Result<(), TeamError> {
    let path = role_dir(user_root, role_id)?
        .join(KNOWLEDGE_DIR)
        .join(checked_name(name)?);
    if !path.is_file() {
        return Err(TeamError::new(TEAM_KNOWLEDGE_NOT_FOUND, "没有这个文件"));
    }
    std::fs::remove_file(&path).map_err(|e| io_error("删除", e))
}

/// 角色删除后清掉他的资料与索引；没有时什么也不做。
pub fn remove_role_data(user_root: &Path, role_id: &str) -> Result<(), TeamError> {
    let dir = role_dir(user_root, role_id)?;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| io_error("删除", e))?;
    }
    Ok(())
}
