//! 把 manifest 的各项校验串起来：字段、token、布局、对比度、资源引用闭集与数量上限。
//! 纯函数：输入是解析好的 manifest 和包内文件名，导入、预检、Skill 打包共用。

use super::asset_refs::{collect_refs, AssetRef};
use super::codes;
use super::constants::{
    ICON_FILE, MANIFEST_FILE, MAX_FONTS, MAX_ICONS, MAX_REGION_IMAGES, MAX_VIDEOS, PREVIEW_FILE,
};
use super::contrast::check_contrast;
use super::entry_names::ref_allowed;
use super::layout::validate_layout;
use super::manifest::ThemeManifest;
use super::manifest_check::check_fields;
use super::report::{ThemeAssetKind, ThemeImportReport, ThemeIssue};
use super::tokens::validate_tokens;
use std::collections::BTreeSet;

#[derive(Debug, Clone)]
pub struct Validated {
    /// token 与布局已规范化；资源路径仍是包内路径。
    pub manifest: ThemeManifest,
    /// 按（路径, 类别）去重后的引用。
    pub refs: Vec<AssetRef>,
    pub errors: Vec<ThemeIssue>,
    pub report: ThemeImportReport,
}

pub fn validate_manifest(
    mut manifest: ThemeManifest,
    file_names: &BTreeSet<String>,
    app_version: &str,
) -> Validated {
    let mut errors = Vec::new();
    let mut report = ThemeImportReport::default();
    check_fields(&manifest, app_version, &mut errors);

    let tokens = validate_tokens(&manifest.tokens, false);
    report.contrast = check_contrast(
        manifest.base_or_default(),
        &tokens.parsed_light,
        &tokens.parsed_dark,
    );
    manifest.tokens = tokens.normalized;
    report.dropped_tokens.extend(tokens.dropped);
    errors.extend(tokens.errors);
    if let Some(login_tokens) = manifest
        .login
        .as_mut()
        .and_then(|login| login.tokens.as_mut())
    {
        let outcome = validate_tokens(login_tokens, true);
        *login_tokens = outcome.normalized;
        report.dropped_tokens.extend(outcome.dropped);
        errors.extend(outcome.errors);
    }
    if let Some(layout) = manifest.layout.take() {
        manifest.layout = Some(validate_layout(&layout, &mut errors));
    }

    // 根目录的 icon.png / preview.png 是固定名字，资源管理器扩展不读 manifest 也认，
    // 所以包里有就算被引用。
    if manifest.icon.is_none() && file_names.contains(ICON_FILE) {
        manifest.icon = Some(ICON_FILE.to_string());
    }
    if manifest.preview.is_none() && file_names.contains(PREVIEW_FILE) {
        manifest.preview = Some(PREVIEW_FILE.to_string());
    }

    let refs = dedupe(collect_refs(&manifest));
    check_refs(&refs, file_names, &mut errors);
    check_counts(&manifest, &refs, &mut errors);
    let referenced: BTreeSet<&str> = refs.iter().map(|r| r.path.as_str()).collect();
    report.dropped_files = file_names
        .iter()
        .filter(|name| name.as_str() != MANIFEST_FILE && !referenced.contains(name.as_str()))
        .cloned()
        .collect();
    if !report.dropped_files.is_empty() {
        report.warnings.push(ThemeIssue::new(
            codes::WARN_FILE_DROPPED,
            "包里有没被引用的文件，导入时丢弃",
            None,
        ));
    }
    if !report.dropped_tokens.is_empty() {
        report.warnings.push(ThemeIssue::new(
            codes::WARN_TOKEN_DROPPED,
            "有不在白名单的变量，导入时丢弃",
            None,
        ));
    }
    if report.contrast.iter().any(|result| !result.passed) {
        report.warnings.push(ThemeIssue::new(
            codes::WARN_CONTRAST_LOW,
            "有文字和背景的对比度不够，应用后可能看不清",
            None,
        ));
    }
    Validated {
        manifest,
        refs,
        errors,
        report,
    }
}

fn dedupe(refs: Vec<AssetRef>) -> Vec<AssetRef> {
    let mut seen = BTreeSet::new();
    refs.into_iter()
        .filter(|r| seen.insert((r.path.clone(), r.kind)))
        .collect()
}

fn check_refs(refs: &[AssetRef], file_names: &BTreeSet<String>, errors: &mut Vec<ThemeIssue>) {
    for r in refs {
        if !ref_allowed(&r.path, r.kind) {
            errors.push(ThemeIssue::new(
                codes::ASSET_REF_INVALID,
                format!("资源放错了位置或格式不对：{}", r.path),
                Some(r.field.clone()),
            ));
        } else if !file_names.contains(&r.path) {
            errors.push(ThemeIssue::new(
                codes::ASSET_MISSING,
                format!("包里找不到引用的资源：{}", r.path),
                Some(r.field.clone()),
            ));
        }
    }
}

fn distinct(refs: &[AssetRef], kinds: &[ThemeAssetKind]) -> usize {
    refs.iter()
        .filter(|r| kinds.contains(&r.kind))
        .map(|r| r.path.as_str())
        .collect::<BTreeSet<_>>()
        .len()
}

fn check_counts(manifest: &ThemeManifest, refs: &[AssetRef], errors: &mut Vec<ThemeIssue>) {
    let limits = [
        (
            distinct(refs, &[ThemeAssetKind::Icon, ThemeAssetKind::WindowIcon]),
            MAX_ICONS,
            "图标最多 400 个",
        ),
        (
            distinct(refs, &[ThemeAssetKind::Font]),
            MAX_FONTS,
            "字体最多 2 个",
        ),
        (
            distinct(refs, &[ThemeAssetKind::Video]),
            MAX_VIDEOS,
            "视频最多 4 个",
        ),
        (
            manifest.regions.len(),
            MAX_REGION_IMAGES,
            "区块背景图最多 6 张",
        ),
    ];
    for (count, limit, message) in limits {
        if count > limit {
            errors.push(ThemeIssue::new(codes::ASSET_LIMIT, message, None));
        }
    }
}

/// 把错误列表压成一个 `ThemeError`：码取第一条，消息列出全部（导入时整包拒）。
#[cfg(feature = "gui")]
pub fn first_error(errors: &[ThemeIssue]) -> Option<super::error::ThemeError> {
    let first = errors.first()?;
    let code = codes_static(&first.code);
    let message = errors
        .iter()
        .map(|issue| match &issue.path {
            Some(path) => format!("{path}: {}", issue.message),
            None => issue.message.clone(),
        })
        .collect::<Vec<_>>()
        .join("；");
    Some(super::error::ThemeError::new(code, message))
}

/// 报告里的码是 `String`（要序列化），错误要 `&'static str`；只会是本模块登记过的码。
#[cfg(feature = "gui")]
fn codes_static(code: &str) -> &'static str {
    codes::ALL
        .iter()
        .copied()
        .find(|known| *known == code)
        .unwrap_or(codes::MANIFEST_INVALID)
}
