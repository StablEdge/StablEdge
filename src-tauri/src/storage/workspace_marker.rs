//! 工作区 `.sd` 标记文件读写。

use super::db::constants::{SD_MARKER_VERSION, WORKSPACE_MARKER_FILE};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SdMarker {
    pub uuid: String,
    pub version: u32,
}

/// 在工作区根目录写入 `.sd` 标记。
pub fn write_marker(workspace_root: &Path, uuid: &str) -> Result<(), String> {
    let marker = SdMarker {
        uuid: uuid.to_string(),
        version: SD_MARKER_VERSION,
    };
    let path = workspace_root.join(WORKSPACE_MARKER_FILE);
    let json = serde_json::to_string_pretty(&marker).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("write {}: {e}", path.display()))
}

/// 读取工作区根目录的 `.sd` 标记；不存在或损坏返回 `None`。
pub fn read_marker(workspace_root: &Path) -> Option<SdMarker> {
    let path = workspace_root.join(WORKSPACE_MARKER_FILE);
    let content = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str(&content).ok()
}
