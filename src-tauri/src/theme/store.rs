//! 主题库 `<user_root>/themes` 的读写：列表、规范化 manifest 与资源清单、删除、按块读资源。
//! 主题目录只由导入（整目录 rename）和删除（先改名 `.trash-*` 再删）改动，读的一方不加锁。

use super::codes;
use super::constants::{MANIFEST_FILE, META_FILE};
use super::error::{ThemeError, ThemeResult};
use super::ids::validate_theme_id;
use super::manifest::ThemeManifest;
use super::report::{
    ThemeActiveState, ThemeMeta, ThemePayload, ThemeSummary, ThemeUpdateCandidate,
};
#[cfg(feature = "gui")]
use super::{
    constants::{MAX_ASSET_READ_BYTES, STAGING_SUFFIX_HEX_LEN, TMP_SUFFIX, TRASH_PREFIX},
    ids::{random_hex, validate_asset_hash},
    report::ThemeAssetInfo,
};
use serde::de::DeserializeOwned;
#[cfg(feature = "gui")]
use serde::Serialize;
use std::fs;
#[cfg(feature = "gui")]
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

fn corrupt(what: &str) -> ThemeError {
    ThemeError::new(codes::STORE_CORRUPT, format!("主题数据损坏：{what}"))
}

fn not_found() -> ThemeError {
    ThemeError::new(codes::NOT_FOUND, "找不到这个主题")
}

/// 原子写 JSON：先写同目录的 `.tmp`，再 rename 覆盖。
#[cfg(feature = "gui")]
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> ThemeResult<()> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| ThemeError::io("序列化主题数据失败", error))?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(TMP_SUFFIX);
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes).map_err(|error| ThemeError::io("写入主题数据失败", error))?;
    fs::rename(&tmp, path).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        ThemeError::io("写入主题数据失败", error)
    })
}

/// 读 JSON；文件不存在返回 `Ok(None)`，解析失败按损坏处理。
pub fn read_json<T: DeserializeOwned>(path: &Path) -> ThemeResult<Option<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(ThemeError::io("读取主题数据失败", error)),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|_| {
        corrupt(
            &path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
        )
    })
}

pub fn theme_dir(themes_root: &Path, theme_id: &str) -> ThemeResult<PathBuf> {
    validate_theme_id(theme_id)?;
    let dir = themes_root.join(theme_id);
    if !dir.is_dir() {
        return Err(not_found());
    }
    Ok(dir)
}

pub fn read_meta(theme_dir: &Path) -> ThemeResult<ThemeMeta> {
    read_json(&theme_dir.join(META_FILE))?.ok_or_else(not_found)
}

pub fn read_manifest(theme_dir: &Path) -> ThemeResult<ThemeManifest> {
    read_json(&theme_dir.join(MANIFEST_FILE))?.ok_or_else(not_found)
}

/// `ui_theme_load` 的内容。
pub fn load_payload(
    themes_root: &Path,
    theme_id: &str,
    revision: u64,
) -> ThemeResult<ThemePayload> {
    let dir = theme_dir(themes_root, theme_id)?;
    let meta = read_meta(&dir)?;
    Ok(ThemePayload {
        theme_id: theme_id.to_string(),
        manifest: read_manifest(&dir)?,
        assets: meta.assets,
        revision,
        layout_applied: false,
        layout_revision_at_apply: None,
    })
}

/// 同 `load_payload`，另带上 `active.json` 的布局状态：只有加载的是当前生效主题时照实填，
/// 否则 `layout_applied = false`、`layout_revision_at_apply = None`。
pub fn load_payload_with_layout(
    themes_root: &Path,
    theme_id: &str,
    active: &ThemeActiveState,
) -> ThemeResult<ThemePayload> {
    let mut payload = load_payload(themes_root, theme_id, active.revision)?;
    if active.theme_id.as_deref() == Some(theme_id) {
        payload.layout_applied = active.layout_applied;
        payload.layout_revision_at_apply = active
            .layout_revision_at_apply
            .filter(|_| active.layout_applied);
    }
    Ok(payload)
}

pub fn summarize(manifest: &ThemeManifest, meta: &ThemeMeta, active: bool) -> ThemeSummary {
    let logo = manifest.brand.as_ref().and_then(|brand| brand.logo.clone());
    ThemeSummary {
        theme_id: meta.theme_id.clone(),
        name: manifest.name.clone(),
        description: manifest.description.clone(),
        author: manifest.author.clone(),
        version: manifest.version.clone(),
        base: manifest.base_or_default().as_str().to_string(),
        author_theme_id: meta.author_theme_id.clone(),
        source: meta.source,
        imported_at_ms: meta.imported_at_ms,
        icon_hash: manifest
            .icon
            .clone()
            .or(logo)
            .or_else(|| manifest.preview.clone()),
        preview_hash: manifest.preview.clone(),
        has_layout: manifest.has_workspace_layout(),
        low_contrast: meta.report.contrast.iter().any(|result| !result.passed),
        active,
    }
}

pub fn summary(
    themes_root: &Path,
    theme_id: &str,
    active_id: Option<&str>,
) -> ThemeResult<ThemeSummary> {
    let dir = theme_dir(themes_root, theme_id)?;
    let (manifest, meta) = (read_manifest(&dir)?, read_meta(&dir)?);
    Ok(summarize(&manifest, &meta, active_id == Some(theme_id)))
}

/// 主题库里的全部主题，新导入的在前；读不出来的目录跳过（记日志，不让整个列表失败）。
pub fn list(themes_root: &Path, active_id: Option<&str>) -> ThemeResult<Vec<ThemeSummary>> {
    let entries = match fs::read_dir(themes_root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(ThemeError::io("读取主题目录失败", error)),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if validate_theme_id(&name).is_err() || !entry.path().is_dir() {
            continue;
        }
        match summary(themes_root, &name, active_id) {
            Ok(summary) => out.push(summary),
            Err(error) => {
                tracing::warn!(theme_id = %name, code = error.code, "skip unreadable theme")
            }
        }
    }
    out.sort_by(|left, right| right.imported_at_ms.cmp(&left.imported_at_ms));
    Ok(out)
}

/// 同作者同 id 的已导入主题。
pub fn update_candidates(
    themes_root: &Path,
    author_theme_id: Option<&str>,
) -> ThemeResult<Vec<ThemeUpdateCandidate>> {
    let Some(author_theme_id) = author_theme_id else {
        return Ok(Vec::new());
    };
    Ok(list(themes_root, None)?
        .into_iter()
        .filter(|summary| summary.author_theme_id.as_deref() == Some(author_theme_id))
        .map(|summary| ThemeUpdateCandidate {
            theme_id: summary.theme_id,
            version: summary.version,
        })
        .collect())
}

/// 删除主题目录：先改名成 `.trash-*`（瞬间从列表消失），再删。
#[cfg(feature = "gui")]
pub fn delete(themes_root: &Path, theme_id: &str) -> ThemeResult<()> {
    let dir = theme_dir(themes_root, theme_id)?;
    let trash = themes_root.join(format!(
        "{TRASH_PREFIX}{}",
        random_hex(STAGING_SUFFIX_HEX_LEN)
    ));
    fs::rename(&dir, &trash).map_err(|error| ThemeError::io("删除主题失败", error))?;
    if let Err(error) = fs::remove_dir_all(&trash) {
        tracing::warn!(%error, "theme trash left behind; removed on next import");
    }
    Ok(())
}

/// 资源清单里查一个哈希。
#[cfg(feature = "gui")]
pub fn find_asset<'a>(assets: &'a [ThemeAssetInfo], hash: &str) -> ThemeResult<&'a ThemeAssetInfo> {
    validate_asset_hash(hash)?;
    assets
        .iter()
        .find(|asset| asset.hash == hash)
        .ok_or_else(|| ThemeError::new(codes::ASSET_NOT_IN_MANIFEST, "资源不在主题的资源清单里"))
}

/// 主题目录下资源文件的绝对路径；`file` 只能是 `assets/<hash>.<ext>`（清单由宿主写，仍防一手）。
#[cfg(feature = "gui")]
pub fn asset_path(dir: &Path, asset: &ThemeAssetInfo) -> ThemeResult<PathBuf> {
    let expected_prefix = format!("{}/{}.", super::constants::ASSETS_DIR, asset.hash);
    let ext = asset
        .file
        .strip_prefix(&expected_prefix)
        .filter(|ext| !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric()))
        .ok_or_else(|| corrupt("资源清单"))?;
    Ok(dir
        .join(super::constants::ASSETS_DIR)
        .join(format!("{}.{ext}", asset.hash)))
}

/// 按块读资源：`length` 1～8 MB，`offset` 不超过文件长度；读到文件末尾为止。
#[cfg(feature = "gui")]
pub fn read_range(path: &Path, offset: u64, length: u64) -> ThemeResult<Vec<u8>> {
    if length == 0 || length > MAX_ASSET_READ_BYTES {
        return Err(ThemeError::new(
            codes::READ_RANGE_INVALID,
            "单次读取 1 字节到 8 MB",
        ));
    }
    let mut file =
        fs::File::open(path).map_err(|error| ThemeError::io("读取主题资源失败", error))?;
    let len = file
        .metadata()
        .map_err(|error| ThemeError::io("读取主题资源失败", error))?
        .len();
    if offset > len {
        return Err(ThemeError::new(
            codes::READ_RANGE_INVALID,
            "读取位置超出资源长度",
        ));
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| ThemeError::io("读取主题资源失败", error))?;
    let want = length.min(len - offset);
    let mut bytes = Vec::with_capacity(usize::try_from(want).unwrap_or_default());
    file.take(want)
        .read_to_end(&mut bytes)
        .map_err(|error| ThemeError::io("读取主题资源失败", error))?;
    Ok(bytes)
}

/// `ui_theme_asset_read` 的内容。
#[cfg(feature = "gui")]
pub fn read_theme_asset(
    themes_root: &Path,
    theme_id: &str,
    hash: &str,
    offset: u64,
    length: u64,
) -> ThemeResult<Vec<u8>> {
    let dir = theme_dir(themes_root, theme_id)?;
    let meta = read_meta(&dir)?;
    let asset = find_asset(&meta.assets, hash)?;
    read_range(&asset_path(&dir, asset)?, offset, length)
}
