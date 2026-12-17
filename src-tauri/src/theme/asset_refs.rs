//! manifest 里所有资源引用的统一遍历：收集（校验、闭集）和改写（换成哈希名）走同一份
//! 字段表，不会出现「校验漏了某个字段、改写却改了」的漂移。

use super::entry_names::{extension_of, is_video_ext};
use super::manifest::ThemeManifest;
use super::report::ThemeAssetKind;

/// 一处资源引用：包内路径、按哪类资源处理、出现在哪个字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRef {
    pub path: String,
    pub kind: ThemeAssetKind,
    pub field: String,
}

/// `splash.media` 既可以是视频也可以是静态图：按扩展名分。
fn splash_kind(path: &str) -> ThemeAssetKind {
    if extension_of(path).is_some_and(is_video_ext) {
        ThemeAssetKind::Video
    } else {
        ThemeAssetKind::Background
    }
}

/// 逐个访问可变引用；`visit(路径, 类别, 字段名)`。
pub fn for_each_ref_mut(
    manifest: &mut ThemeManifest,
    visit: &mut dyn FnMut(&mut String, ThemeAssetKind, &str),
) {
    if let Some(font) = manifest.typography.as_mut().and_then(|t| t.font.as_mut()) {
        if let Some(path) = font.latin.as_mut() {
            visit(path, ThemeAssetKind::Font, "typography.font.latin");
        }
        if let Some(path) = font.other.as_mut() {
            visit(path, ThemeAssetKind::Font, "typography.font.other");
        }
    }
    if let Some(brand) = manifest.brand.as_mut() {
        if let Some(path) = brand.logo.as_mut() {
            visit(path, ThemeAssetKind::Icon, "brand.logo");
        }
        if let Some(path) = brand.window_icon.as_mut() {
            visit(path, ThemeAssetKind::WindowIcon, "brand.windowIcon");
        }
    }
    if let Some(background) = manifest.login.as_mut().and_then(|l| l.background.as_mut()) {
        for path in &mut background.video {
            visit(path, ThemeAssetKind::Video, "login.background.video");
        }
        if let Some(path) = background.image.as_mut() {
            visit(path, ThemeAssetKind::Background, "login.background.image");
        }
    }
    if let Some(path) = manifest.splash.as_mut().and_then(|s| s.media.as_mut()) {
        let kind = splash_kind(path);
        visit(path, kind, "splash.media");
    }
    for (name, region) in &mut manifest.regions {
        let field = format!("regions.{name}.image");
        visit(&mut region.image, ThemeAssetKind::Background, &field);
    }
    if let Some(icons) = manifest.icons.as_mut() {
        for (name, path) in &mut icons.by_name {
            visit(path, ThemeAssetKind::Icon, &format!("icons.byName.{name}"));
        }
        for (slot, path) in &mut icons.by_slot {
            visit(path, ThemeAssetKind::Icon, &format!("icons.bySlot.{slot}"));
        }
    }
    if let Some(path) = manifest.icon.as_mut() {
        visit(path, ThemeAssetKind::ThemeIcon, "icon");
    }
    if let Some(path) = manifest.preview.as_mut() {
        visit(path, ThemeAssetKind::Preview, "preview");
    }
}

pub fn collect_refs(manifest: &ThemeManifest) -> Vec<AssetRef> {
    let mut copy = manifest.clone();
    let mut refs = Vec::new();
    for_each_ref_mut(&mut copy, &mut |path, kind, field| {
        refs.push(AssetRef {
            path: path.clone(),
            kind,
            field: field.to_string(),
        });
    });
    refs
}
