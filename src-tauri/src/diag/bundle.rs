//! 本地日志包：从日志目录按白名单收集宿主 / sidecar 日志、最近 crash 报告与退出记录，
//! 脱敏、限量后连同 `environment.json` / `manifest.json` 写成 zip。只写本机、不联网。
//!
//! 白名单之外的文件一律不读：`user.db`、对话内容、`llm-captures/`、`system-prompts/`
//! 及数据目录其它内容都不会进包。唯一例外是当前账号的插件工作室预览残留标记：只读，
//! 只收状态、时间戳与固定步骤名（见 `studio_residue`）。

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use super::constants::{
    BUNDLE_MAX_CRASH_REPORTS, BUNDLE_MAX_EXIT_RECORDS, BUNDLE_MAX_FILES, BUNDLE_MAX_FILE_BYTES,
    BUNDLE_MAX_TOTAL_BYTES, BUNDLE_PARTIAL_SUFFIX, ENTRY_ENVIRONMENT, ENTRY_MANIFEST,
    EXCLUDED_DIRS, EXCLUDED_EXTENSIONS, SIDECAR_LOG_FILE, SIDECAR_LOG_ROTATED_FILE, ZIP_DIR_CRASH,
    ZIP_DIR_LOGS,
};
use super::redact::redact_bundle_text;
use super::studio_residue::residue_entry;
use crate::crash::exit_constants::EXIT_HISTORY_FILE;
use crate::crash::paths::{HOST_PANIC_PREFIX, LOG_EXTENSION};
use crate::observability::host_log::{HOST_LOG_FILE, HOST_LOG_ROTATED_FILE};

/// 打包结果，返回前端展示「已保存到 …」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct LogBundleResult {
    /// 写好的 zip 绝对路径。
    pub path: String,
    /// 包内条目名（含 environment.json / manifest.json）。
    pub files: Vec<String>,
    /// 包内容（脱敏后、压缩前）总字节数。
    pub total_bytes: u64,
    /// 是否有文件被截断或因上限被跳过。
    pub truncated: bool,
}

/// 收集来源目录（生产为 `<config>/logs` 与 `<config>/logs/crash`；测试指向 tempdir）。
#[derive(Debug, Clone)]
pub struct BundleSources {
    pub logs_dir: PathBuf,
    pub crash_dir: PathBuf,
    /// 当前账号容器根目录，只用来读预览残留标记；`None` 时不写这一项。
    pub user_root: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
struct ManifestEntry {
    name: String,
    bytes: u64,
    truncated: bool,
}

#[derive(Debug, Serialize)]
struct Manifest {
    included: Vec<ManifestEntry>,
    skipped: Vec<String>,
    max_total_bytes: u64,
    max_file_bytes: u64,
}

/// 收集 → 写 `<dest>.partial` → rename 为 `dest`。失败时删掉半成品。
pub fn write_bundle(
    sources: &BundleSources,
    environment_json: &str,
    dest: &Path,
) -> std::io::Result<LogBundleResult> {
    let (entries, manifest) = collect(sources);
    let partial = partial_path(dest);
    let written = write_zip(&partial, environment_json, &entries, &manifest);
    if let Err(error) = written {
        let _ = std::fs::remove_file(&partial);
        return Err(error);
    }
    std::fs::rename(&partial, dest)?;
    let mut files = vec![ENTRY_ENVIRONMENT.to_string(), ENTRY_MANIFEST.to_string()];
    files.extend(entries.iter().map(|(name, _)| name.clone()));
    Ok(LogBundleResult {
        path: dest.to_string_lossy().into_owned(),
        files,
        total_bytes: entries.iter().map(|(_, text)| text.len() as u64).sum(),
        truncated: !manifest.skipped.is_empty() || manifest.included.iter().any(|e| e.truncated),
    })
}

/// 候选文件（包内名, 磁盘路径, 行数上限）。
fn candidates(sources: &BundleSources) -> Vec<(String, PathBuf, Option<usize>)> {
    let mut out: Vec<(String, PathBuf, Option<usize>)> = [
        HOST_LOG_FILE,
        HOST_LOG_ROTATED_FILE,
        SIDECAR_LOG_FILE,
        SIDECAR_LOG_ROTATED_FILE,
    ]
    .into_iter()
    .map(|name| {
        (
            zip_name(ZIP_DIR_LOGS, name),
            sources.logs_dir.join(name),
            None,
        )
    })
    .collect();
    out.push((
        zip_name(ZIP_DIR_LOGS, EXIT_HISTORY_FILE),
        sources.logs_dir.join(EXIT_HISTORY_FILE),
        Some(BUNDLE_MAX_EXIT_RECORDS),
    ));
    out.extend(
        recent_crash_reports(&sources.crash_dir)
            .into_iter()
            .map(|(name, path)| (zip_name(ZIP_DIR_CRASH, &name), path, None)),
    );
    out
}

fn collect(sources: &BundleSources) -> (Vec<(String, String)>, Manifest) {
    let mut entries = Vec::new();
    let mut manifest = Manifest {
        included: Vec::new(),
        skipped: Vec::new(),
        max_total_bytes: BUNDLE_MAX_TOTAL_BYTES,
        max_file_bytes: BUNDLE_MAX_FILE_BYTES,
    };
    let mut total: u64 = 0;
    for (name, path, max_lines) in candidates(sources) {
        if !is_regular_file(&path) || is_excluded(&path) {
            continue;
        }
        let remaining = BUNDLE_MAX_TOTAL_BYTES.saturating_sub(total);
        if entries.len() >= BUNDLE_MAX_FILES || remaining == 0 {
            manifest.skipped.push(name);
            continue;
        }
        let Ok((raw, cut)) = read_tail(&path, BUNDLE_MAX_FILE_BYTES.min(remaining)) else {
            manifest.skipped.push(name);
            continue;
        };
        let (raw, cut_lines) = keep_last_lines(raw, max_lines);
        let mut text = redact_bundle_text(&raw);
        // 脱敏可能让文本变长；超出剩余额度时截在字符边界。
        let over = truncate_to(&mut text, remaining);
        let bytes = text.len() as u64;
        total += bytes;
        manifest.included.push(ManifestEntry {
            name: name.clone(),
            bytes,
            truncated: cut || cut_lines || over,
        });
        entries.push((name, text));
    }
    if let Some((name, text)) = residue_entry(sources.user_root.as_deref()) {
        manifest.included.push(ManifestEntry {
            name: name.clone(),
            bytes: text.len() as u64,
            truncated: false,
        });
        entries.push((name, text));
    }
    (entries, manifest)
}

fn write_zip(
    path: &Path,
    environment_json: &str,
    entries: &[(String, String)],
    manifest: &Manifest,
) -> std::io::Result<()> {
    let file = std::fs::File::create(path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let manifest_json = serde_json::to_string_pretty(manifest).map_err(std::io::Error::other)?;
    let fixed = [
        (ENTRY_ENVIRONMENT, redact_bundle_text(environment_json)),
        (ENTRY_MANIFEST, manifest_json),
    ];
    let all = fixed
        .iter()
        .map(|(name, text)| (*name, text.as_str()))
        .chain(
            entries
                .iter()
                .map(|(name, text)| (name.as_str(), text.as_str())),
        );
    for (name, text) in all {
        zip.start_file(name, options)
            .map_err(std::io::Error::other)?;
        zip.write_all(text.as_bytes())?;
    }
    zip.finish().map_err(std::io::Error::other)?.sync_all()
}

/// 读文件尾部至多 `max_bytes`；从中间截入时丢掉第一行半行。返回 (文本, 是否截断)。
fn read_tail(path: &Path, max_bytes: u64) -> std::io::Result<(String, bool)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let cut = len > max_bytes;
    if cut {
        file.seek(SeekFrom::Start(len - max_bytes))?;
    }
    let mut bytes = Vec::new();
    file.take(max_bytes).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if !cut {
        return Ok((text, false));
    }
    let tail = text.split_once('\n').map(|(_, rest)| rest.to_string());
    Ok((tail.unwrap_or_default(), true))
}

fn keep_last_lines(text: String, max_lines: Option<usize>) -> (String, bool) {
    let Some(max) = max_lines else {
        return (text, false);
    };
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= max {
        return (text, false);
    }
    let mut kept = lines[lines.len() - max..].join("\n");
    kept.push('\n');
    (kept, true)
}

fn truncate_to(text: &mut String, max_bytes: u64) -> bool {
    let max = usize::try_from(max_bytes).unwrap_or(usize::MAX);
    if text.len() <= max {
        return false;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    true
}

/// 最近的 crash 报告（文件名带 UTC 时间戳，按名倒序即按时间倒序）。
fn recent_crash_reports(crash_dir: &Path) -> Vec<(String, PathBuf)> {
    let suffix = format!(".{LOG_EXTENSION}");
    let mut found: Vec<(String, PathBuf)> = std::fs::read_dir(crash_dir)
        .map(|it| {
            it.filter_map(Result::ok)
                .filter_map(|entry| {
                    let name = entry.file_name().to_str()?.to_string();
                    let matches = name.starts_with(HOST_PANIC_PREFIX) && name.ends_with(&suffix);
                    matches.then(|| (name, entry.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.truncate(BUNDLE_MAX_CRASH_REPORTS);
    found
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

/// 防御性排除：数据库类扩展名、位于对话内容目录下的文件。
pub(super) fn is_excluded(path: &Path) -> bool {
    let matches_any = |part: Option<&std::ffi::OsStr>, list: &[&str]| {
        part.and_then(|p| p.to_str())
            .is_some_and(|p| list.iter().any(|item| p.eq_ignore_ascii_case(item)))
    };
    let parent_name = path.parent().and_then(Path::file_name);
    matches_any(path.extension(), &EXCLUDED_EXTENSIONS) || matches_any(parent_name, &EXCLUDED_DIRS)
}

fn zip_name(dir: &str, name: &str) -> String {
    format!("{dir}/{name}")
}

fn partial_path(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_os_string();
    name.push(BUNDLE_PARTIAL_SUFFIX);
    PathBuf::from(name)
}

#[cfg(test)]
#[path = "bundle_tests.rs"]
mod tests;
