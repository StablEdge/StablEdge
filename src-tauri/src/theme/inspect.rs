//! 导入前检查（`ui_theme_inspect`）：不落盘，在内存里跑和导入同一套校验，返回摘要、预览图、
//! 丢弃项、对比度和错误列表。包内容有问题时仍返回 `Ok`（`ok = false`、`errors` 非空），
//! 只有包文件本身读不到才返回 `Err`。摘要取自 `theme-peek`，和资源管理器里显示的一致。

use super::asset_refs::AssetRef;
use super::codes;
use super::constants::INSPECT_PREVIEW_MAX_BYTES;
use super::error::{ThemeError, ThemeResult};
use super::manifest::ThemeManifest;
use super::manifest_check::parse_manifest;
use super::materialize::record_streamed;
use super::report::{
    ThemeAssetKind, ThemeImportReport, ThemeInlineImage, ThemeInspectReport, ThemeIssue,
};
use super::scan::{scan_archive, PackageScan};
use super::store;
use super::validate::validate_manifest;
use super::verify::{check_streamed, is_streamed, process_small, read_small};
use base64::Engine;
use stabledge_theme_peek::{read_summary, ThemeSummary as PeekSummary};
use std::fs;
use std::io::{Read, Seek};
use std::path::Path;

fn issue_of(error: &ThemeError, field: Option<&str>) -> ThemeIssue {
    ThemeIssue::new(error.code, error.message.clone(), field.map(str::to_string))
}

fn base_report(package_bytes: u64, peek: Option<PeekSummary>) -> ThemeInspectReport {
    let peek = peek.unwrap_or_default();
    ThemeInspectReport {
        ok: false,
        name: peek.name,
        description: peek.description,
        author: peek.author,
        version: peek.version,
        base: None,
        min_app_version: None,
        author_theme_id: peek.id,
        package_bytes,
        has_layout: false,
        preview: None,
        errors: Vec::new(),
        report: ThemeImportReport::default(),
        update_candidates: Vec::new(),
    }
}

/// 检查一个包；`themes_root` 用来找「同作者同 id」的已导入主题。
pub fn inspect_package(
    package: &Path,
    themes_root: &Path,
    app_version: &str,
) -> ThemeResult<ThemeInspectReport> {
    let unreadable = |error: std::io::Error| {
        ThemeError::new(
            codes::PACKAGE_UNREADABLE,
            format!("主题包无法读取：{error}"),
        )
    };
    let package_bytes = fs::metadata(package).map_err(unreadable)?.len();
    let peek = fs::File::open(package)
        .ok()
        .and_then(|file| read_summary(file).ok());
    let mut out = base_report(package_bytes, peek);
    let file = fs::File::open(package).map_err(unreadable)?;
    let mut archive = match zip::ZipArchive::new(file) {
        Ok(archive) => archive,
        Err(_) => {
            out.errors.push(ThemeIssue::new(
                codes::PACKAGE_INVALID,
                "主题包无法解析",
                None,
            ));
            return Ok(out);
        }
    };
    let scan = match scan_archive(&mut archive) {
        Ok(scan) => scan,
        Err(error) => {
            out.errors.push(issue_of(&error, None));
            return Ok(out);
        }
    };
    let manifest = match parse_manifest(&scan.manifest) {
        Ok(manifest) => manifest,
        Err(error) => {
            out.errors.push(issue_of(&error, None));
            return Ok(out);
        }
    };
    fill_from_manifest(&mut out, &manifest);
    let validated = validate_manifest(manifest, &scan.names(), app_version);
    out.has_layout = validated.manifest.has_workspace_layout();
    out.errors = validated.errors;
    out.report = validated.report;
    if out.errors.is_empty() {
        verify_assets(&mut archive, &scan, &validated.refs, &mut out);
    }
    out.update_candidates = store::update_candidates(themes_root, out.author_theme_id.as_deref())?;
    out.ok = out.errors.is_empty();
    Ok(out)
}

/// `theme-peek` 读不出来的字段（或它读不到时）用解析后的 manifest 补上。
fn fill_from_manifest(out: &mut ThemeInspectReport, manifest: &ThemeManifest) {
    if out.name.is_empty() {
        out.name = manifest.name.clone();
    }
    if out.description.is_empty() {
        out.description = manifest.description.clone();
    }
    out.author = out.author.take().or_else(|| manifest.author.clone());
    out.version = out.version.take().or_else(|| manifest.version.clone());
    out.author_theme_id = manifest.id.clone();
    out.base = Some(manifest.base_or_default().as_str().to_string());
    out.min_app_version = manifest.min_app_version.clone();
}

/// 逐个资源按导入的规则校验（小资源整份校验 / 重编码，字体视频只读开头）；错误收集齐再返回。
fn verify_assets<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    scan: &PackageScan,
    refs: &[AssetRef],
    out: &mut ThemeInspectReport,
) {
    for r in refs {
        let Some(scanned) = scan.files.get(&r.path) else {
            continue;
        };
        let mut entry = match archive.by_index(scanned.index) {
            Ok(entry) => entry,
            Err(_) => {
                out.errors.push(ThemeIssue::new(
                    codes::PACKAGE_INVALID,
                    "主题包条目无法读取",
                    Some(r.field.clone()),
                ));
                continue;
            }
        };
        let result = if is_streamed(r.kind) {
            check_streamed(&mut entry, r, scanned.size).map(|checked| {
                record_streamed(&mut out.report, r, scanned.size, checked.family);
            })
        } else {
            read_small(&mut entry, r)
                .and_then(|raw| process_small(&raw, r))
                .map(|asset| {
                    let inline = r.kind == ThemeAssetKind::Preview
                        && asset.bytes.len() as u64 <= INSPECT_PREVIEW_MAX_BYTES;
                    if inline {
                        out.preview = Some(ThemeInlineImage {
                            mime: asset.mime.to_string(),
                            base64: base64::engine::general_purpose::STANDARD.encode(&asset.bytes),
                        });
                    }
                })
        };
        if let Err(error) = result {
            out.errors.push(issue_of(&error, Some(&r.field)));
        }
    }
}
