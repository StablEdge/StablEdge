//! 导出（`ui_theme_export`）：按规范化 manifest 把主题重新打成 `.sdt`。资源从哈希名还原成
//! 包内路径（`assets/<目录>/<哈希>.<扩展名>`、根目录的 `icon.png` / `preview.png`），`id` 还原成
//! 作者写的 id，这样别人再导入时仍能识别成「同一主题」。可选带上用户当前的面板布局（方案 2.8 第 6 条）。
//! 写包先写同目录的 `.tmp` 再 rename，失败不留半个文件。

use super::codes;
use super::constants::{THEME_PACKAGE_EXTENSION, TMP_SUFFIX};
use super::entry_names::{is_video_ext, EXT_JPEG, EXT_JPG, EXT_OTF, EXT_TTF, EXT_WOFF2};
use super::error::{ThemeError, ThemeResult};
#[cfg(feature = "gui")]
use super::{
    asset_refs::for_each_ref_mut,
    constants::{ICON_FILE, MANIFEST_FILE, PREVIEW_FILE},
    entry_names::{export_dir, extension_of},
    layout::validate_layout,
    manifest::ThemeManifest,
    report::{ThemeAssetKind, ThemeExportResult},
    store::{asset_path, read_manifest, read_meta, theme_dir},
    validate::first_error,
};
#[cfg(feature = "gui")]
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
#[cfg(feature = "gui")]
use std::io::Write;
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

/// 包里的一个条目：内存里的字节，或要原样拷进去的文件。
pub enum PackEntry {
    #[cfg(feature = "gui")]
    Bytes(Vec<u8>),
    File(PathBuf),
}

fn path_invalid(message: &str) -> ThemeError {
    ThemeError::new(codes::EXPORT_PATH_INVALID, message)
}

/// 输出路径：绝对路径、扩展名 `.sdt`、父目录存在、本身不是目录。
pub fn validate_output_path(output: &Path) -> ThemeResult<()> {
    if !output.is_absolute() {
        return Err(path_invalid("导出路径必须是绝对路径"));
    }
    let is_sdt = output
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(THEME_PACKAGE_EXTENSION));
    if !is_sdt {
        return Err(path_invalid("导出文件的扩展名必须是 .sdt"));
    }
    if !output.parent().is_some_and(Path::is_dir) {
        return Err(path_invalid("导出目录不存在"));
    }
    if output.is_dir() {
        return Err(path_invalid("导出路径是一个目录"));
    }
    Ok(())
}

/// 已经压缩过的格式（字体、视频、JPEG）原样存，其余 deflate。
fn options_for(name: &str, size: u64) -> SimpleFileOptions {
    let ext = name.rsplit('.').next().unwrap_or_default();
    let stored =
        is_video_ext(ext) || [EXT_WOFF2, EXT_TTF, EXT_OTF, EXT_JPG, EXT_JPEG].contains(&ext);
    let method = if stored {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    };
    SimpleFileOptions::default()
        .compression_method(method)
        .large_file(size >= u64::from(u32::MAX))
}

fn write_entries(file: fs::File, entries: &BTreeMap<String, PackEntry>) -> ThemeResult<u64> {
    let io = |error: std::io::Error| ThemeError::io("写入主题包失败", error);
    let zip_io = |error: zip::result::ZipError| ThemeError::io("写入主题包失败", error);
    let mut writer = zip::ZipWriter::new(file);
    for (name, entry) in entries {
        match entry {
            #[cfg(feature = "gui")]
            PackEntry::Bytes(bytes) => {
                writer
                    .start_file(name.as_str(), options_for(name, bytes.len() as u64))
                    .map_err(zip_io)?;
                writer.write_all(bytes).map_err(io)?;
            }
            PackEntry::File(path) => {
                let size = fs::metadata(path).map_err(io)?.len();
                writer
                    .start_file(name.as_str(), options_for(name, size))
                    .map_err(zip_io)?;
                let mut source = fs::File::open(path).map_err(io)?;
                std::io::copy(&mut source, &mut writer).map_err(io)?;
            }
        }
    }
    let file = writer.finish().map_err(zip_io)?;
    Ok(file.metadata().map_err(io)?.len())
}

/// 把条目写成 `.sdt`：先写 `<output>.tmp`，成功后 rename 覆盖。返回包的字节数。
pub fn write_package(output: &Path, entries: &BTreeMap<String, PackEntry>) -> ThemeResult<u64> {
    let mut tmp = output.as_os_str().to_owned();
    tmp.push(TMP_SUFFIX);
    let tmp = PathBuf::from(tmp);
    let file = fs::File::create(&tmp).map_err(|error| ThemeError::io("创建主题包失败", error))?;
    let result = write_entries(file, entries).and_then(|bytes| {
        fs::rename(&tmp, output)
            .map(|_| bytes)
            .map_err(|error| ThemeError::io("保存主题包失败", error))
    });
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(feature = "gui")]
fn package_name(kind: ThemeAssetKind, hash: &str, file: &str) -> String {
    match kind {
        ThemeAssetKind::Preview => PREVIEW_FILE.to_string(),
        ThemeAssetKind::ThemeIcon => ICON_FILE.to_string(),
        _ => {
            let ext = file.rsplit('.').next().unwrap_or_default();
            format!("{}/{hash}.{ext}", export_dir(kind))
        }
    }
}

#[cfg(feature = "gui")]
fn apply_workspace(manifest: &mut ThemeManifest, workspace: Value) -> ThemeResult<()> {
    let mut layout = manifest.layout.clone().unwrap_or_default();
    layout.workspace = Some(workspace);
    let mut errors = Vec::new();
    let normalized = validate_layout(&layout, &mut errors);
    if let Some(error) = first_error(&errors) {
        return Err(ThemeError::new(codes::LAYOUT_INVALID, error.message));
    }
    manifest.layout = Some(normalized);
    Ok(())
}

/// 导出一个已导入的主题。`workspace` 是前端给的当前布局（插件叶子已换成 `pluginSlot`）。
#[cfg(feature = "gui")]
pub fn export_theme(
    themes_root: &Path,
    theme_id: &str,
    output: &Path,
    workspace: Option<Value>,
) -> ThemeResult<ThemeExportResult> {
    validate_output_path(output)?;
    let dir = theme_dir(themes_root, theme_id)?;
    let mut manifest = read_manifest(&dir)?;
    let meta = read_meta(&dir)?;
    let mut entries = BTreeMap::new();
    let mut broken = None;
    for_each_ref_mut(&mut manifest, &mut |path, kind, field| {
        let Some(asset) = meta.assets.iter().find(|asset| asset.hash == *path) else {
            broken = Some(field.to_string());
            return;
        };
        // 存储后的 manifest 里引用是裸哈希、没有扩展名，`splash.media` 只能按存储文件名再分一次。
        let kind = if kind == ThemeAssetKind::Background
            && extension_of(&asset.file).is_some_and(is_video_ext)
        {
            ThemeAssetKind::Video
        } else {
            kind
        };
        let name = package_name(kind, &asset.hash, &asset.file);
        match asset_path(&dir, asset) {
            Ok(file) => {
                entries.insert(name.clone(), PackEntry::File(file));
                *path = name;
            }
            Err(_) => broken = Some(field.to_string()),
        }
    });
    if let Some(field) = broken {
        return Err(ThemeError::new(
            codes::STORE_CORRUPT,
            format!("主题资源清单缺项：{field}"),
        ));
    }
    manifest.id = meta.author_theme_id.clone();
    if let Some(workspace) = workspace {
        apply_workspace(&mut manifest, workspace)?;
    }
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|error| ThemeError::io("序列化 manifest 失败", error))?;
    entries.insert(MANIFEST_FILE.to_string(), PackEntry::Bytes(manifest_bytes));
    let bytes = write_package(output, &entries)?;
    Ok(ThemeExportResult {
        path: output.to_string_lossy().into_owned(),
        bytes,
    })
}
