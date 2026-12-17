//! 导入的解包一步：流式解到暂存目录的 `raw/`，再按实际写出的字节复查文件集合与体积上限。

use super::{check_cancel, unreadable, Reporter};
use crate::security::archive_extract::{extract_all_observed, ExtractLimits};
use crate::theme::codes;
use crate::theme::constants::{MAX_COMPRESSION_RATIO, MAX_ENTRIES, MAX_NON_STREAM_ASSET_BYTES};
use crate::theme::error::{from_extract, ThemeError, ThemeResult};
use crate::theme::materialize::ExtractedFact;
use crate::theme::progress::ProgressReader;
use crate::theme::report::ThemeImportStage;
use crate::theme::scan::PackageScan;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path};
use std::sync::atomic::AtomicBool;

/// 解包核心的上限：条目数照 3.3；字节数由扫描阶段（80 MB、字体视频不限）和解包后复查把关，
/// 这里不再设总量上限；压缩比按 100 倍。
pub const THEME_EXTRACT_LIMITS: ExtractLimits = ExtractLimits {
    max_entries: MAX_ENTRIES,
    max_archive_bytes: u64::MAX,
    max_expanded_bytes: u64::MAX,
    max_single_file_bytes: u64::MAX,
    max_compression_ratio: Some(MAX_COMPRESSION_RATIO),
};

fn relative_key(relative: &Path) -> String {
    relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub(super) fn extract(
    package: &Path,
    package_len: u64,
    raw_dir: &Path,
    cancel: &AtomicBool,
    reporter: &mut Reporter<'_>,
) -> ThemeResult<BTreeMap<String, ExtractedFact>> {
    let file = fs::File::open(package).map_err(unreadable)?;
    let mut on_read =
        |done: u64| reporter.emit(ThemeImportStage::Extract, done, package_len, None, false);
    let reader = ProgressReader::new(file, cancel, &mut on_read);
    let mut extracted = BTreeMap::new();
    let result = extract_all_observed(
        reader,
        package_len,
        raw_dir,
        &THEME_EXTRACT_LIMITS,
        |file| {
            extracted.insert(
                relative_key(file.relative),
                ExtractedFact {
                    size: file.size,
                    sha256: file.sha256,
                },
            );
        },
    );
    check_cancel(cancel)?;
    result.map_err(from_extract)?;
    Ok(extracted)
}

/// 按实际写出的字节复查：文件集合和扫描一致，字体视频以外合计不超过 80 MB。
pub(super) fn check_extracted(
    scan: &PackageScan,
    extracted: &BTreeMap<String, ExtractedFact>,
) -> ThemeResult<()> {
    if extracted.len() != scan.files.len()
        || !scan.files.keys().all(|name| extracted.contains_key(name))
    {
        return Err(ThemeError::new(
            codes::PACKAGE_INVALID,
            "解包结果和中央目录对不上",
        ));
    }
    let non_stream: u64 = scan
        .files
        .iter()
        .filter(|(_, file)| !file.streamed)
        .filter_map(|(name, _)| extracted.get(name))
        .map(|fact| fact.size)
        .fold(0u64, u64::saturating_add);
    if non_stream > MAX_NON_STREAM_ASSET_BYTES {
        return Err(ThemeError::new(
            codes::ASSETS_TOO_LARGE,
            "字体和视频以外的资源合计超过 80 MB",
        ));
    }
    Ok(())
}
