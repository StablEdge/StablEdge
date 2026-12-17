//! 更新说明的宿主主体（方案 C 支 9b：N21）：读取打包随附的逐版本公告（`version_content/<version>.md`），
//! 图形版 `app_changelog` 和终端桥 `changelog.*` 共用。不在 `gui` 门控里，资源目录从 `HostContext` 取。
//!
//! 公告是**非运行期强依赖**资源：缺目录 / 缺文件只意味着"无公告"，返回空列表而非报错（与
//! `resource_check` 的 fatal smoke 明确区分，见 `docs/工程化落地标准.md` §5.3 / §5.4）。版本号由文件名
//! （去 `.md` 扩展名）决定，正文为原始 markdown。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use specta::Type;

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;

/// 公告资源目录名（打包进 `resource_dir` 的子目录，见 `tauri.conf.json` `bundle.resources` 的
/// `version_content/` 映射）。
const VERSION_CONTENT_DIR: &str = "version_content";
/// 公告文件扩展名；文件名去掉该扩展名即版本号。
const CHANGELOG_FILE_EXT: &str = "md";

/// 错误码（登记见 `docs/error-codes.md` §91.2）。
pub(crate) mod codes {
    /// 资源目录解析不出来，或公告目录存在却枚举失败。
    pub const CHANGELOG_READ_FAILED: &str = "CHANGELOG_READ_FAILED";
}

/// 单条版本更新公告。
#[derive(Debug, Clone, Serialize, Type)]
pub struct ChangelogEntry {
    /// 版本号（来自文件名，如 `0.3.3-beta`）；前端按语义化版本排序。
    pub version: String,
    /// 公告文件更新时间（Unix 秒）；用于前端公告列表的时间副文本。
    pub updated_at: i64,
    /// 公告正文（原始 markdown，前端经 XMarkdown 渲染）。
    pub body: String,
}

/// 公告目录：`resource_dir/version_content`。资源目录解析不出来回 `CHANGELOG_READ_FAILED`。
fn content_dir(ctx: &HostContext) -> CommandResult<PathBuf> {
    ctx.paths()
        .resource_dir()
        .map(|dir| dir.join(VERSION_CONTENT_DIR))
        .ok_or_else(|| {
            SerializableError::new(
                codes::CHANGELOG_READ_FAILED,
                "changelog.resource_dir: unresolved",
            )
        })
}

/// 目录里的全部公告（无序）。目录不存在回空；单个文件读失败跳过（best-effort）。
pub(crate) fn read_dir_entries(dir: &Path) -> CommandResult<Vec<ChangelogEntry>> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let read_dir = fs::read_dir(dir)
        .map_err(|e| SerializableError::internal(codes::CHANGELOG_READ_FAILED, e))?;
    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        if let Some(version) = changelog_version_from_path(&path) {
            if let Ok(body) = fs::read_to_string(&path) {
                entries.push(ChangelogEntry {
                    version,
                    updated_at: changelog_updated_at(&path),
                    body,
                });
            }
        }
    }
    Ok(entries)
}

/// 打包随附的全部公告（无序，调用方自行按 semver 排序）。
pub(crate) fn list(ctx: &HostContext) -> CommandResult<Vec<ChangelogEntry>> {
    read_dir_entries(&content_dir(ctx)?)
}

/// 读取公告文件的修改时间，失败时返回 0（前端会隐藏时间副文本）。
fn changelog_updated_at(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// 从 `*.md` 路径提取版本号（文件名去扩展名）；非 `.md` 或空文件名返回 `None`。
pub(crate) fn changelog_version_from_path(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?;
    if !ext.eq_ignore_ascii_case(CHANGELOG_FILE_EXT) {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    if stem.is_empty() {
        return None;
    }
    Some(stem.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_version_from_md_filename() {
        assert_eq!(
            changelog_version_from_path(Path::new("/x/version_content/0.3.3-beta.md")),
            Some("0.3.3-beta".to_string())
        );
    }

    #[test]
    fn accepts_uppercase_extension() {
        assert_eq!(
            changelog_version_from_path(Path::new("/x/0.4.0.MD")),
            Some("0.4.0".to_string())
        );
    }

    #[test]
    fn ignores_non_md_and_empty_stem() {
        assert_eq!(
            changelog_version_from_path(Path::new("/x/readme.txt")),
            None
        );
        assert_eq!(changelog_version_from_path(Path::new("/x/.md")), None);
        assert_eq!(changelog_version_from_path(Path::new("/x/noext")), None);
    }

    #[test]
    fn missing_dir_is_empty_and_bad_files_are_skipped() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read_dir_entries(&tmp.path().join("none"))
            .unwrap()
            .is_empty());
        std::fs::write(tmp.path().join("0.5.0.md"), "# 0.5.0").unwrap();
        std::fs::write(tmp.path().join("notes.txt"), "skip").unwrap();
        let entries = read_dir_entries(tmp.path()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].version, "0.5.0");
        assert_eq!(entries[0].body, "# 0.5.0");
        assert!(entries[0].updated_at > 0);
    }
}
