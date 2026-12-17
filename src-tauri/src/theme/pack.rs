//! Skill 打包（`/secure/theme/pack`，方案 6.2 路线 A）：把工作区里的主题源目录打成 `.sdt`，
//! 再用导入同一套校验检查一遍，返回检查报告。Skill 打出来的包因此一定能导入。
//! 只收源目录里的 `manifest.json`、`icon.png`、`preview.png` 和 `assets/` 下四个固定子目录里的
//! 普通文件；软链、别的文件一律不收（不会把工作区里的别的东西带进包）。

use super::codes;
use super::constants::{ASSETS_DIR, ICON_FILE, MANIFEST_FILE, MAX_ENTRIES, PREVIEW_FILE};
use super::entry_names::{classify, EntryClass, DIR_FONTS, DIR_ICONS, DIR_IMAGES, DIR_MEDIA};
use super::error::{ThemeError, ThemeResult};
use super::export::{validate_output_path, write_package, PackEntry};
use super::inspect::inspect_package;
use super::report::ThemeInspectReport;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// `/secure/theme/pack` 的返回。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemePackResult {
    pub path: String,
    pub bytes: u64,
    pub inspect: ThemeInspectReport,
}

/// 普通文件（不跟软链）。
fn is_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

fn collect(source_dir: &Path) -> ThemeResult<BTreeMap<String, PackEntry>> {
    let mut entries = BTreeMap::new();
    for name in [MANIFEST_FILE, ICON_FILE, PREVIEW_FILE] {
        let path = source_dir.join(name);
        if is_plain_file(&path) {
            entries.insert(name.to_string(), PackEntry::File(path));
        }
    }
    if !entries.contains_key(MANIFEST_FILE) {
        return Err(ThemeError::new(
            codes::MANIFEST_MISSING,
            "源目录里没有 manifest.json",
        ));
    }
    for dir in [DIR_IMAGES, DIR_ICONS, DIR_FONTS, DIR_MEDIA] {
        let relative = dir.trim_start_matches(ASSETS_DIR).trim_start_matches('/');
        let folder = source_dir.join(ASSETS_DIR).join(relative);
        let Ok(children) = fs::read_dir(&folder) else {
            continue;
        };
        for child in children.flatten() {
            let path = child.path();
            let name = format!("{dir}/{}", child.file_name().to_string_lossy());
            let accepted =
                is_plain_file(&path) && matches!(classify(&name), Ok(EntryClass::Asset { .. }));
            if accepted {
                entries.insert(name, PackEntry::File(path));
            }
            if entries.len() > MAX_ENTRIES {
                return Err(ThemeError::new(
                    codes::TOO_MANY_ENTRIES,
                    "源目录里的文件超过 400 个",
                ));
            }
        }
    }
    Ok(entries)
}

/// 打包并检查。检查不通过也保留包文件（Skill 要看报告改了重打），由 `inspect.ok` 区分。
pub fn pack_theme(
    source_dir: &Path,
    output: &Path,
    themes_root: &Path,
    app_version: &str,
) -> ThemeResult<ThemePackResult> {
    if !source_dir.is_dir() {
        return Err(ThemeError::new(codes::NOT_FOUND, "主题源目录不存在"));
    }
    validate_output_path(output)?;
    let entries = collect(source_dir)?;
    let bytes = write_package(output, &entries)?;
    let inspect = inspect_package(output, themes_root, app_version)?;
    Ok(ThemePackResult {
        path: output.to_string_lossy().into_owned(),
        bytes,
        inspect,
    })
}
