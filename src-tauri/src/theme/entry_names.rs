//! 包内条目名规则（方案 3.1、3.5 第 1、3 条）：只许 `[a-z0-9._-]` 和 `/`，深度 ≤ 3，
//! 固定目录收固定扩展名，别的扩展名整包拒。资源引用走同一套规则。

use super::codes;
use super::constants::{ICON_FILE, MANIFEST_FILE, MAX_ENTRY_DEPTH, PREVIEW_FILE};
use super::error::{ThemeError, ThemeResult};
use super::report::ThemeAssetKind;

pub const DIR_IMAGES: &str = "assets/images";
pub const DIR_ICONS: &str = "assets/icons";
pub const DIR_FONTS: &str = "assets/fonts";
pub const DIR_MEDIA: &str = "assets/media";
const DIR_ASSETS: &str = "assets";
const SEPARATOR: char = '/';

pub const EXT_PNG: &str = "png";
pub const EXT_JPG: &str = "jpg";
pub const EXT_JPEG: &str = "jpeg";
pub const EXT_SVG: &str = "svg";
pub const EXT_WOFF2: &str = "woff2";
pub const EXT_TTF: &str = "ttf";
pub const EXT_OTF: &str = "otf";
pub const EXT_MP4: &str = "mp4";
pub const EXT_WEBM: &str = "webm";

const IMAGE_EXTS: &[&str] = &[EXT_PNG, EXT_JPG, EXT_JPEG];
const ICON_EXTS: &[&str] = &[EXT_SVG, EXT_PNG];
const FONT_EXTS: &[&str] = &[EXT_WOFF2, EXT_TTF, EXT_OTF];
const MEDIA_EXTS: &[&str] = &[EXT_MP4, EXT_WEBM];
const ASSET_DIRS: &[(&str, &[&str])] = &[
    (DIR_IMAGES, IMAGE_EXTS),
    (DIR_ICONS, ICON_EXTS),
    (DIR_FONTS, FONT_EXTS),
    (DIR_MEDIA, MEDIA_EXTS),
];

/// 条目归类。目录条目单独一类，解包时跳过。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntryClass {
    Directory,
    Manifest,
    Root,
    Asset { dir: &'static str, ext: String },
}

fn unsafe_name(name: &str) -> ThemeError {
    ThemeError::new(codes::ENTRY_UNSAFE, format!("包内条目名不合法：{name}"))
}

/// 字符、分段与深度。`name` 不含目录条目末尾的 `/`。
pub fn validate_name(name: &str) -> ThemeResult<()> {
    let allowed = |c: char| {
        c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-' | SEPARATOR)
    };
    if name.is_empty() || name.starts_with(SEPARATOR) || !name.chars().all(allowed) {
        return Err(unsafe_name(name));
    }
    let segments: Vec<&str> = name.split(SEPARATOR).collect();
    if segments.len() > MAX_ENTRY_DEPTH
        || segments
            .iter()
            .any(|segment| segment.is_empty() || *segment == "." || *segment == "..")
    {
        return Err(unsafe_name(name));
    }
    Ok(())
}

pub fn extension_of(name: &str) -> Option<&str> {
    let file = name.rsplit(SEPARATOR).next()?;
    let (stem, ext) = file.rsplit_once('.')?;
    (!stem.is_empty() && !ext.is_empty()).then_some(ext)
}

fn parent_of(name: &str) -> &str {
    name.rsplit_once(SEPARATOR).map_or("", |(parent, _)| parent)
}

/// 中央目录里的一个条目归类；不在 3.1 列表里的整包拒。
pub fn classify(raw_name: &str) -> ThemeResult<EntryClass> {
    if let Some(dir) = raw_name.strip_suffix(SEPARATOR) {
        validate_name(dir)?;
        let known = dir == DIR_ASSETS || ASSET_DIRS.iter().any(|(asset_dir, _)| *asset_dir == dir);
        return if known {
            Ok(EntryClass::Directory)
        } else {
            Err(rejected(raw_name))
        };
    }
    validate_name(raw_name)?;
    if raw_name == MANIFEST_FILE {
        return Ok(EntryClass::Manifest);
    }
    if raw_name == PREVIEW_FILE || raw_name == ICON_FILE {
        return Ok(EntryClass::Root);
    }
    let parent = parent_of(raw_name);
    let ext = extension_of(raw_name).ok_or_else(|| rejected(raw_name))?;
    ASSET_DIRS
        .iter()
        .find(|(dir, exts)| *dir == parent && exts.contains(&ext))
        .map(|(dir, _)| EntryClass::Asset {
            dir,
            ext: ext.to_string(),
        })
        .ok_or_else(|| rejected(raw_name))
}

fn rejected(name: &str) -> ThemeError {
    ThemeError::new(
        codes::EXTENSION_REJECTED,
        format!("主题包里不允许这个文件：{name}"),
    )
}

pub fn is_video_ext(ext: &str) -> bool {
    MEDIA_EXTS.contains(&ext)
}

/// 资源引用是否放在这类资源该在的位置（目录 + 扩展名）。
pub fn ref_allowed(path: &str, kind: ThemeAssetKind) -> bool {
    if validate_name(path).is_err() {
        return false;
    }
    let parent = parent_of(path);
    let ext = extension_of(path).unwrap_or_default();
    match kind {
        ThemeAssetKind::Preview => path == PREVIEW_FILE,
        ThemeAssetKind::ThemeIcon => path == ICON_FILE,
        ThemeAssetKind::Background => parent == DIR_IMAGES && IMAGE_EXTS.contains(&ext),
        ThemeAssetKind::WindowIcon => parent == DIR_ICONS && ext == EXT_PNG,
        ThemeAssetKind::Icon => parent == DIR_ICONS && ICON_EXTS.contains(&ext),
        ThemeAssetKind::Font => parent == DIR_FONTS && FONT_EXTS.contains(&ext),
        ThemeAssetKind::Video => parent == DIR_MEDIA && MEDIA_EXTS.contains(&ext),
    }
}

/// 导出时资源回到哪个目录（与 `ref_allowed` 对应）。
#[cfg(feature = "gui")]
pub fn export_dir(kind: ThemeAssetKind) -> &'static str {
    match kind {
        ThemeAssetKind::Background => DIR_IMAGES,
        ThemeAssetKind::WindowIcon | ThemeAssetKind::Icon => DIR_ICONS,
        ThemeAssetKind::Font => DIR_FONTS,
        ThemeAssetKind::Video => DIR_MEDIA,
        ThemeAssetKind::Preview | ThemeAssetKind::ThemeIcon => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_reject_traversal_case_depth_and_odd_characters() {
        for bad in [
            "../manifest.json",
            "/manifest.json",
            "assets\\images\\a.png",
            "c:/a.png",
            "Assets/images/a.png",
            "assets/images/deep/a.png",
            "assets//a.png",
            "assets/./a.png",
            "a b.png",
        ] {
            assert!(validate_name(bad).is_err(), "{bad}");
        }
        assert!(validate_name("assets/images/sea-1.jpg").is_ok());
    }

    #[test]
    fn classify_rejects_scripts_and_wrong_directories() {
        for bad in [
            "assets/images/a.js",
            "index.html",
            "theme.css",
            "assets/icons/a.svgz",
            "assets/fonts/a.png",
            "assets/other/",
            "readme.md",
        ] {
            assert_eq!(
                classify(bad).unwrap_err().code,
                codes::EXTENSION_REJECTED,
                "{bad}"
            );
        }
        assert_eq!(classify("manifest.json").unwrap(), EntryClass::Manifest);
        assert_eq!(classify("assets/").unwrap(), EntryClass::Directory);
        assert!(matches!(
            classify("assets/media/login.webm").unwrap(),
            EntryClass::Asset { dir: DIR_MEDIA, .. }
        ));
    }

    #[test]
    fn refs_must_match_their_kind() {
        assert!(ref_allowed("assets/icons/logo.svg", ThemeAssetKind::Icon));
        assert!(!ref_allowed(
            "assets/icons/logo.svg",
            ThemeAssetKind::WindowIcon
        ));
        assert!(!ref_allowed("assets/images/a.png", ThemeAssetKind::Font));
        assert!(ref_allowed("preview.png", ThemeAssetKind::Preview));
        assert!(!ref_allowed(
            "assets/images/preview.png",
            ThemeAssetKind::Preview
        ));
    }
}
