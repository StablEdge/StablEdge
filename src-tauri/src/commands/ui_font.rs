//! 界面自定义字体：把同一字体家族的文件复制进 `<user_root>/fonts`。
//!
//! 下拉列表里只占一项。原文件后来被删掉或移动，界面仍读这份内部副本。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::theme::sfnt::{family_from_name_table, read_u16, read_u32};
use base64::Engine;
use std::path::{Path, PathBuf};
use tauri::State;

pub mod codes {
    pub const OP_FAILED: &str = "UI_FONT_OP_FAILED";
}

const FONT_DIR: &str = "fonts";
const MANIFEST_FILE: &str = "family.json";
/// 单个字体文件上限。必须高于 50MB，中日韩家族的单字重经常更大。
const MAX_FONT_BYTES: u64 = 200 * 1024 * 1024;
const MAX_FAMILY_FACES: usize = 32;
const FONT_EXTS: &[&str] = &["ttf", "otf", "ttc", "woff", "woff2"];

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StoredUiFontFace {
    pub file_name: String,
    /// 用户选中的文件名（不含目录），用来在读不出字体族名时显示。
    pub source_name: String,
    pub data_url: String,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StoredUiFont {
    pub faces: Vec<StoredUiFontFace>,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct FamilyManifest {
    faces: Vec<ManifestFace>,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct ManifestFace {
    file: String,
    source_name: String,
}

struct Candidate {
    path: PathBuf,
    ext: String,
    source_name: String,
    family: Option<String>,
}

fn font_dir(user_root: &Path) -> PathBuf {
    user_root.join(FONT_DIR)
}

fn extension_of(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if FONT_EXTS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

fn mime_of(ext: &str) -> &'static str {
    match ext {
        "otf" => "font/otf",
        "ttc" => "font/collection",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "font/ttf",
    }
}

fn source_label(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("font")
        .to_string()
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

fn data_url(path: &Path, ext: &str) -> CommandResult<String> {
    let bytes = std::fs::read(path).map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("读取已保存的字体失败: {error}"))
    })?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{};base64,{encoded}", mime_of(ext)))
}

fn name_table_from_sfnt(file: &[u8], base: usize) -> Option<&[u8]> {
    let num_tables = read_u16(file, base + 4)? as usize;
    for index in 0..num_tables {
        let record = base + 12 + index * 16;
        let tag = file.get(record..record + 4)?;
        if tag != b"name" {
            continue;
        }
        let offset = read_u32(file, record + 8)?;
        let length = read_u32(file, record + 12)?;
        return file.get(offset..offset + length);
    }
    None
}

/// 用来判断两个文件是不是同一个字体家族。读不出时返回空。
fn font_family_key(bytes: &[u8]) -> Option<String> {
    let table = if bytes.get(0..4) == Some(b"ttcf") {
        let base = read_u32(bytes, 12)?;
        name_table_from_sfnt(bytes, base)?
    } else if bytes.get(0..4) == Some(b"wOFF") {
        let num_tables = read_u16(bytes, 12)? as usize;
        let mut found = None;
        for index in 0..num_tables {
            let record = 44 + index * 20;
            if bytes.get(record..record + 4) != Some(b"name") {
                continue;
            }
            let offset = read_u32(bytes, record + 4)?;
            let compressed = read_u32(bytes, record + 8)?;
            let original = read_u32(bytes, record + 12)?;
            if compressed != original {
                return None;
            }
            found = bytes.get(offset..offset + original);
            break;
        }
        found?
    } else {
        name_table_from_sfnt(bytes, 0)?
    };
    family_from_name_table(table)
}

fn validate_selected(path: &Path) -> CommandResult<Candidate> {
    let ext = extension_of(path).ok_or_else(|| {
        SerializableError::validation("只接受 ttf、otf、ttc、woff、woff2 字体文件")
    })?;
    let meta = std::fs::metadata(path)
        .map_err(|_| SerializableError::validation("找不到选中的字体文件"))?;
    if !meta.is_file() {
        return Err(SerializableError::validation("选中的路径不是字体文件"));
    }
    if meta.len() == 0 || meta.len() > MAX_FONT_BYTES {
        return Err(SerializableError::validation("字体文件为空，或超过 200MB"));
    }
    let bytes = std::fs::read(path).map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("读取字体文件失败: {error}"))
    })?;
    Ok(Candidate {
        path: path.to_path_buf(),
        ext,
        source_name: source_label(path),
        family: font_family_key(&bytes),
    })
}

fn sibling_fonts(
    dir: &Path,
    family: &str,
    seen: &std::collections::HashSet<String>,
) -> Vec<Candidate> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if seen.contains(&path_key(&path)) || extension_of(&path).is_none() {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FONT_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        if font_family_key(&bytes).as_deref() != Some(family) {
            continue;
        }
        found.push(Candidate {
            path,
            ext: extension_of(&entry.path()).unwrap_or_else(|| "ttf".to_string()),
            source_name: source_label(&entry.path()),
            family: Some(family.to_string()),
        });
    }
    found.sort_by(|left, right| left.source_name.cmp(&right.source_name));
    found
}

fn collect_family(source_paths: &[String]) -> CommandResult<Vec<Candidate>> {
    if source_paths.is_empty() {
        return Err(SerializableError::validation("没有选中字体文件"));
    }
    let mut selected = Vec::with_capacity(source_paths.len());
    for source in source_paths {
        selected.push(validate_selected(Path::new(source))?);
    }
    let primary = selected.iter().find_map(|item| item.family.clone());
    if let Some(family) = primary.as_deref() {
        if selected
            .iter()
            .any(|item| item.family.as_ref().is_some_and(|name| name != family))
        {
            return Err(SerializableError::validation("请一次只添加同一个字体家族"));
        }
    }

    let mut seen = std::collections::HashSet::new();
    let mut family_faces = Vec::new();
    for item in selected {
        let key = path_key(&item.path);
        if seen.insert(key) {
            family_faces.push(item);
        }
    }
    if let Some(family) = primary {
        let mut dirs = Vec::new();
        for item in &family_faces {
            if let Some(parent) = item.path.parent() {
                let key = path_key(parent);
                if !dirs.iter().any(|dir: &PathBuf| path_key(dir) == key) {
                    dirs.push(parent.to_path_buf());
                }
            }
        }
        for dir in dirs {
            for sibling in sibling_fonts(&dir, &family, &seen) {
                seen.insert(path_key(&sibling.path));
                family_faces.push(sibling);
            }
        }
    }
    if family_faces.len() > MAX_FAMILY_FACES {
        family_faces.truncate(MAX_FAMILY_FACES);
    }
    Ok(family_faces)
}

fn remove_previous_faces(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".tmp") {
            continue;
        }
        let _ = std::fs::remove_file(entry.path());
    }
}

fn import_font_family(user_root: &Path, source_paths: &[String]) -> CommandResult<StoredUiFont> {
    let faces = collect_family(source_paths)?;
    let dir = font_dir(user_root);
    std::fs::create_dir_all(&dir).map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("创建字体目录失败: {error}"))
    })?;

    let mut staged = Vec::with_capacity(faces.len());
    for (index, face) in faces.iter().enumerate() {
        let file_name = format!("face-{index}.{}", face.ext);
        let temporary = dir.join(format!("{file_name}.tmp"));
        std::fs::copy(&face.path, &temporary).map_err(|error| {
            SerializableError::new(codes::OP_FAILED, format!("保存字体文件失败: {error}"))
        })?;
        staged.push((
            temporary,
            file_name,
            face.source_name.clone(),
            face.ext.clone(),
        ));
    }
    remove_previous_faces(&dir);
    let mut manifest_faces = Vec::with_capacity(staged.len());
    for (temporary, file_name, source_name, _) in &staged {
        let dest = dir.join(file_name);
        if let Err(error) = std::fs::rename(temporary, &dest) {
            let _ = std::fs::remove_file(temporary);
            return Err(SerializableError::new(
                codes::OP_FAILED,
                format!("保存字体文件失败: {error}"),
            ));
        }
        manifest_faces.push(ManifestFace {
            file: file_name.clone(),
            source_name: source_name.clone(),
        });
    }
    let manifest = serde_json::to_vec(&FamilyManifest {
        faces: manifest_faces,
    })
    .map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("保存字体家族清单失败: {error}"))
    })?;
    std::fs::write(dir.join(MANIFEST_FILE), manifest).map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("保存字体家族清单失败: {error}"))
    })?;
    load_stored(&dir)?
        .ok_or_else(|| SerializableError::new(codes::OP_FAILED, "保存后的字体家族读不回来"))
}

fn load_stored(dir: &Path) -> CommandResult<Option<StoredUiFont>> {
    let manifest_path = dir.join(MANIFEST_FILE);
    if !manifest_path.is_file() {
        return Ok(None);
    }
    let bytes = std::fs::read(&manifest_path).map_err(|error| {
        SerializableError::new(codes::OP_FAILED, format!("读取字体家族清单失败: {error}"))
    })?;
    let manifest: FamilyManifest = serde_json::from_slice(&bytes)
        .map_err(|_| SerializableError::new(codes::OP_FAILED, "字体家族清单无法解析"))?;
    let mut faces = Vec::new();
    for face in manifest.faces {
        let path = dir.join(&face.file);
        if !path.is_file() {
            continue;
        }
        let ext = extension_of(&path).unwrap_or_else(|| "ttf".to_string());
        faces.push(StoredUiFontFace {
            file_name: face.file,
            source_name: face.source_name,
            data_url: data_url(&path, &ext)?,
        });
    }
    if faces.is_empty() {
        return Ok(None);
    }
    Ok(Some(StoredUiFont { faces }))
}

fn load_font_family(user_root: &Path) -> CommandResult<Option<StoredUiFont>> {
    load_stored(&font_dir(user_root))
}

/// 复制同一字体家族的文件到账号数据目录。同目录里族名相同的其他文件会一起收下。
#[tauri::command]
#[specta::specta]
pub async fn ui_font_import(
    state: State<'_, AppState>,
    source_paths: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<StoredUiFont> {
    let _guard = account_write_guard(&state, &scope_token, "ui_font_import").await?;
    import_font_family(&state.user_root(), &source_paths)
}

/// 读取已经保存在账号数据目录里的字体家族。没有保存过时返回空。
#[tauri::command]
#[specta::specta]
pub async fn ui_font_load(state: State<'_, AppState>) -> CommandResult<Option<StoredUiFont>> {
    load_font_family(&state.user_root())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_font(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn u16(value: u16) -> [u8; 2] {
        value.to_be_bytes()
    }

    fn u32(value: u32) -> [u8; 4] {
        value.to_be_bytes()
    }

    fn sfnt_named(family: &str) -> Vec<u8> {
        let mut encoded = Vec::new();
        for unit in family.encode_utf16() {
            encoded.extend(unit.to_be_bytes());
        }
        let string_offset: u16 = 18;
        let mut name = Vec::new();
        name.extend(u16(0));
        name.extend(u16(1));
        name.extend(u16(string_offset));
        name.extend(u16(3));
        name.extend(u16(1));
        name.extend(u16(0x0409));
        name.extend(u16(16));
        name.extend(u16(encoded.len() as u16));
        name.extend(u16(0));
        name.extend(&encoded);
        let table_offset = 28u32;
        let mut file = Vec::new();
        file.extend([0x00, 0x01, 0x00, 0x00]);
        file.extend(u16(1));
        file.extend([0, 0, 0, 0, 0, 0]);
        file.extend(b"name");
        file.extend([0, 0, 0, 0]);
        file.extend(u32(table_offset));
        file.extend(u32(name.len() as u32));
        file.extend(name);
        file
    }

    #[test]
    fn single_file_may_exceed_50mb() {
        const OVER_50_MB: u64 = 50 * 1024 * 1024 + 1;
        const { assert!(OVER_50_MB <= MAX_FONT_BYTES) };
        const { assert!(MAX_FONT_BYTES > 50 * 1024 * 1024) };
    }

    #[test]
    fn import_keeps_one_family_including_siblings_and_replaces_the_previous_copy() {
        let root = std::env::temp_dir().join(format!("ui-font-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let source_dir = root.join("picked");
        let regular = write_font(&source_dir, "Regular.ttf", &sfnt_named("LXGW WenKai"));
        let _bold = write_font(&source_dir, "Bold.ttf", &sfnt_named("LXGW WenKai"));
        let _other = write_font(&source_dir, "Other.otf", &sfnt_named("Another Family"));

        let imported = import_font_family(&root, &[regular.to_str().unwrap().to_string()]).unwrap();
        assert_eq!(imported.faces.len(), 2);
        assert!(imported
            .faces
            .iter()
            .any(|face| face.source_name == "Regular.ttf"));
        assert!(imported
            .faces
            .iter()
            .any(|face| face.source_name == "Bold.ttf"));
        assert!(imported
            .faces
            .iter()
            .all(|face| face.source_name != "Other.otf"));
        assert!(root.join("fonts/family.json").is_file());

        let replacement = write_font(&source_dir, "Only.otf", &sfnt_named("Solo"));
        let replaced =
            import_font_family(&root, &[replacement.to_str().unwrap().to_string()]).unwrap();
        assert_eq!(replaced.faces.len(), 1);
        assert_eq!(replaced.faces[0].source_name, "Only.otf");
        let loaded = load_font_family(&root).unwrap().unwrap();
        assert_eq!(loaded.faces.len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn import_rejects_a_non_font_and_a_mixed_family() {
        let root = std::env::temp_dir().join(format!("ui-font-bad-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let source = write_font(&root.join("picked"), "notes.txt", b"hello");
        let error = import_font_family(&root, &[source.to_str().unwrap().to_string()]).unwrap_err();
        assert_eq!(error.code, "VALIDATION_FAILED");

        let dir = root.join("mixed");
        let first = write_font(&dir, "A.ttf", &sfnt_named("Family A"));
        let second = write_font(&dir, "B.ttf", &sfnt_named("Family B"));
        let error = import_font_family(
            &root,
            &[
                first.to_str().unwrap().to_string(),
                second.to_str().unwrap().to_string(),
            ],
        )
        .unwrap_err();
        assert_eq!(error.code, "VALIDATION_FAILED");
        let _ = std::fs::remove_dir_all(&root);
    }
}
