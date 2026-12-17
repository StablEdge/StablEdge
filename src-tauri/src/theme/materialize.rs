//! 导入的「校验」阶段：把解到 `raw/` 的条目逐个校验并落成 `theme/assets/<sha256>.<ext>`，
//! 再把 manifest 里的引用换成资源哈希。小资源整份读进内存校验、重编码 / 净化后写出；
//! 字体和视频只顺序读开头一段校验，原文件直接 rename 过去（大小不限，不复制）。

use super::asset_refs::AssetRef;
use super::codes;
use super::constants::LARGE_VIDEO_HINT_BYTES;
use super::report::{ThemeAssetKind, ThemeFontInfo, ThemeImportReport, ThemeIssue};
#[cfg(feature = "gui")]
use super::{
    asset_refs::for_each_ref_mut,
    constants::ASSETS_DIR,
    entry_names::extension_of,
    error::{ThemeError, ThemeResult},
    manifest::ThemeManifest,
    report::ThemeAssetInfo,
    verify::{check_streamed, is_streamed, process_small, read_small},
};
#[cfg(feature = "gui")]
use crate::security::stream_digest::{digest_reader, to_hex};
#[cfg(feature = "gui")]
use std::collections::BTreeMap;
#[cfg(feature = "gui")]
use std::fs;
#[cfg(feature = "gui")]
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use std::sync::atomic::{AtomicBool, Ordering};

const FONT_FIELD_PREFIX: &str = "typography.font.";

/// 解包时观察到的一个文件：实际写出的字节数和 sha256。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtractedFact {
    pub size: u64,
    pub sha256: [u8; 32],
}

/// 校验阶段的输入。
#[cfg(feature = "gui")]
pub struct MaterializeInput<'a> {
    pub raw_dir: &'a Path,
    pub theme_dir: &'a Path,
    pub refs: &'a [AssetRef],
    pub extracted: &'a BTreeMap<String, ExtractedFact>,
    pub cancel: &'a AtomicBool,
    /// `(已校验字节, 当前条目)`。
    pub progress: &'a mut dyn FnMut(u64, &str),
}

/// 校验结果：资源清单（按哈希去重）与（路径, 类别）→ 哈希的映射。
#[cfg(feature = "gui")]
#[derive(Debug, Default)]
pub struct Materialized {
    pub assets: Vec<ThemeAssetInfo>,
    pub hashes: BTreeMap<(String, ThemeAssetKind), String>,
}

#[cfg(feature = "gui")]
pub fn asset_file_name(hash: &str, ext: &str) -> String {
    format!("{ASSETS_DIR}/{hash}.{ext}")
}

#[cfg(feature = "gui")]
fn raw_path(raw_dir: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(raw_dir.to_path_buf(), |path, part| path.join(part))
}

#[cfg(feature = "gui")]
fn io_error(context: &str) -> impl Fn(std::io::Error) -> ThemeError + '_ {
    move |error| ThemeError::io(context, error)
}

#[cfg(feature = "gui")]
pub fn materialize(
    input: MaterializeInput<'_>,
    report: &mut ThemeImportReport,
) -> ThemeResult<Materialized> {
    let assets_dir = input.theme_dir.join(ASSETS_DIR);
    fs::create_dir_all(&assets_dir).map_err(io_error("创建主题资源目录失败"))?;
    let mut out = Materialized::default();
    let mut done = 0u64;
    for r in input.refs {
        if input.cancel.load(Ordering::SeqCst) {
            return Err(ThemeError::cancelled());
        }
        (input.progress)(done, &r.path);
        let fact = input.extracted.get(&r.path).copied().ok_or_else(|| {
            ThemeError::new(
                codes::ASSET_MISSING,
                format!("包里找不到引用的资源：{}", r.path),
            )
        })?;
        let source = raw_path(input.raw_dir, &r.path);
        let info = if is_streamed(r.kind) {
            materialize_streamed(&source, &assets_dir, r, fact, report)?
        } else {
            materialize_small(&source, &assets_dir, r)?
        };
        done = done.saturating_add(fact.size);
        out.hashes
            .insert((r.path.clone(), r.kind), info.hash.clone());
        if !out.assets.iter().any(|known| known.hash == info.hash) {
            out.assets.push(info);
        }
    }
    Ok(out)
}

#[cfg(feature = "gui")]
fn materialize_small(
    source: &Path,
    assets_dir: &Path,
    r: &AssetRef,
) -> ThemeResult<ThemeAssetInfo> {
    let mut file = fs::File::open(source).map_err(io_error("读取主题资源失败"))?;
    let raw = read_small(&mut file, r)?;
    let asset = process_small(&raw, r)?;
    let (_, digest) =
        digest_reader(&mut asset.bytes.as_slice()).map_err(io_error("计算资源哈希失败"))?;
    let hash = to_hex(&digest);
    let file_name = asset_file_name(&hash, asset.ext);
    let target = assets_dir.join(format!("{hash}.{}", asset.ext));
    if !target.exists() {
        fs::write(&target, &asset.bytes).map_err(io_error("写入主题资源失败"))?;
    }
    Ok(ThemeAssetInfo {
        hash,
        kind: r.kind,
        mime: asset.mime.to_string(),
        bytes: asset.bytes.len() as u64,
        file: file_name,
    })
}

#[cfg(feature = "gui")]
fn materialize_streamed(
    source: &Path,
    assets_dir: &Path,
    r: &AssetRef,
    fact: ExtractedFact,
    report: &mut ThemeImportReport,
) -> ThemeResult<ThemeAssetInfo> {
    let checked = {
        let mut file = fs::File::open(source).map_err(io_error("读取主题资源失败"))?;
        check_streamed(&mut file, r, fact.size)?
    };
    let hash = to_hex(&fact.sha256);
    let ext = extension_of(&r.path).unwrap_or_default();
    let target = assets_dir.join(format!("{hash}.{ext}"));
    if target.exists() {
        // 同一份内容被两处引用（例如登录页和启动动画用同一个视频）：保留先落盘的那份。
        let _ = fs::remove_file(source);
    } else {
        fs::rename(source, &target).map_err(io_error("移动主题资源失败"))?;
    }
    record_streamed(report, r, fact.size, checked.family);
    Ok(ThemeAssetInfo {
        hash: hash.clone(),
        kind: r.kind,
        mime: checked.mime.to_string(),
        bytes: fact.size,
        file: asset_file_name(&hash, ext),
    })
}

/// 字体记进报告（弹窗里显示字体名）；超过 100 MB 的视频加一条提醒（方案 8.2 U3：不设上限）。
/// 导入和导入前检查共用。
pub fn record_streamed(
    report: &mut ThemeImportReport,
    r: &AssetRef,
    size: u64,
    family: Option<String>,
) {
    if r.kind == ThemeAssetKind::Font {
        report.fonts.push(ThemeFontInfo {
            slot: r.field.trim_start_matches(FONT_FIELD_PREFIX).to_string(),
            family,
            bytes: size,
        });
    } else if size > LARGE_VIDEO_HINT_BYTES {
        report.warnings.push(ThemeIssue::new(
            codes::WARN_VIDEO_LARGE,
            "视频超过 100 MB，导入和首次播放会慢一些",
            Some(r.field.clone()),
        ));
    }
}

/// 把 manifest 里的包内路径换成资源哈希。映射里没有的引用说明校验阶段漏了，按损坏处理。
#[cfg(feature = "gui")]
pub fn rewrite_refs(
    manifest: &mut ThemeManifest,
    hashes: &BTreeMap<(String, ThemeAssetKind), String>,
) -> ThemeResult<()> {
    let mut missing = None;
    for_each_ref_mut(
        manifest,
        &mut |path, kind, field| match hashes.get(&(path.clone(), kind)) {
            Some(hash) => *path = hash.clone(),
            None => missing = Some(field.to_string()),
        },
    );
    match missing {
        Some(field) => Err(ThemeError::new(
            codes::ASSET_MISSING,
            format!("资源引用没有对应的校验结果：{field}"),
        )),
        None => Ok(()),
    }
}
