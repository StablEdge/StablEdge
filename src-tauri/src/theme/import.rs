//! `.sdt` 导入（方案 3.3、3.5、4.1）：扫描（算整包 sha256）→ 预检中央目录与 manifest →
//! 磁盘预检 → 流式解包到 `.staging-<随机>/raw` → 逐个资源校验落成 `theme/assets` →
//! 写规范化 manifest 与 `meta.json` → rename 成 `<id>`。任何一步失败或取消都删掉暂存目录，
//! 主题库里不会留下半个主题。

use super::constants::{
    MANIFEST_FILE, META_FILE, META_SCHEMA_VERSION, STAGING_PREFIX, STAGING_RAW_DIR,
    STAGING_SUFFIX_HEX_LEN, STAGING_THEME_DIR, TRASH_PREFIX,
};
use super::error::{ThemeError, ThemeResult};
use super::ids::{new_theme_id, random_hex, validate_theme_id};
use super::manifest_check::parse_manifest;
use super::materialize::{materialize, rewrite_refs, MaterializeInput};
use super::progress::{ProgressReader, ProgressThrottle};
use super::report::{ThemeImportStage, ThemeIssue, ThemeMeta, ThemeSource};
use super::scan::{scan_archive, PackageScan};
use super::validate::{first_error, validate_manifest, Validated};
use super::{codes, disk, store};
use crate::security::stream_digest::{digest_reader, to_hex};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

/// 解包与解包后复查单独成块。
#[path = "import_extract.rs"]
mod extraction;
use extraction::{check_extracted, extract};

/// 进度回调：`(阶段, 已完成字节, 总字节, 当前条目)`。由导入自己限频（100 ms）。
pub type ProgressSink<'a> = &'a mut dyn FnMut(ThemeImportStage, u64, u64, Option<&str>);

pub struct ImportRequest<'a> {
    pub package: &'a Path,
    pub themes_root: &'a Path,
    pub app_version: &'a str,
    pub source: ThemeSource,
    /// 「更新已有主题」：同作者同 id 的已导入主题，导入后沿用它的宿主 id。
    pub replace_theme_id: Option<&'a str>,
    pub cancel: &'a AtomicBool,
    pub progress: ProgressSink<'a>,
}

struct Reporter<'a> {
    sink: ProgressSink<'a>,
    throttle: ProgressThrottle,
}

impl Reporter<'_> {
    fn emit(
        &mut self,
        stage: ThemeImportStage,
        done: u64,
        total: u64,
        entry: Option<&str>,
        force: bool,
    ) {
        // zip 读中央目录会回头 seek，累计读到的字节可能略多于包大小。
        if self.throttle.ready(force) {
            (self.sink)(stage, done.min(total), total, entry);
        }
    }
}

/// 本进程正在用的暂存目录。清理残留时跳过它们，免得两次并发导入互删暂存；
/// 单实例保证不会有别的进程写同一个主题库。
fn active_staging() -> &'static Mutex<BTreeSet<PathBuf>> {
    static ACTIVE: OnceLock<Mutex<BTreeSet<PathBuf>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(BTreeSet::new()))
}

/// 暂存目录：离开作用域时删除（提交成功后里面只剩 `raw/` 的残余）。
struct Staging(PathBuf);

impl Staging {
    fn new(path: PathBuf) -> Self {
        if let Ok(mut active) = active_staging().lock() {
            active.insert(path.clone());
        }
        Self(path)
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
        if let Ok(mut active) = active_staging().lock() {
            active.remove(&self.0);
        }
    }
}

/// 清掉崩溃或断电留下的 `.staging-*` / `.trash-*`（不在本进程活跃列表里的）。
pub fn sweep_leftovers(themes_root: &Path) {
    let Ok(entries) = fs::read_dir(themes_root) else {
        return;
    };
    let active = active_staging()
        .lock()
        .map(|set| set.clone())
        .unwrap_or_default();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let leftover = name.starts_with(STAGING_PREFIX) || name.starts_with(TRASH_PREFIX);
        if leftover && path.is_dir() && !active.contains(&path) {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn check_cancel(cancel: &AtomicBool) -> ThemeResult<()> {
    if cancel.load(Ordering::SeqCst) {
        return Err(ThemeError::cancelled());
    }
    Ok(())
}

fn unreadable(error: impl std::fmt::Display) -> ThemeError {
    ThemeError::new(
        codes::PACKAGE_UNREADABLE,
        format!("主题包无法读取：{error}"),
    )
}

/// 导入一个主题包，返回宿主分配（或沿用）的主题 id。
pub fn import_package(request: ImportRequest<'_>) -> ThemeResult<String> {
    let ImportRequest {
        package,
        themes_root,
        app_version,
        source,
        replace_theme_id,
        cancel,
        progress,
    } = request;
    let mut reporter = Reporter {
        sink: progress,
        throttle: ProgressThrottle::default(),
    };
    let package_len = fs::metadata(package).map_err(unreadable)?.len();

    reporter.emit(ThemeImportStage::Scan, 0, package_len, None, true);
    let package_sha256 = hash_package(package, package_len, cancel, &mut reporter)?;
    let (scan, validated) = precheck(package, app_version)?;
    let author_theme_id = validated.manifest.id.clone();
    if let Some(theme_id) = replace_theme_id {
        ensure_replaceable(themes_root, theme_id, author_theme_id.as_deref())?;
    }
    check_cancel(cancel)?;

    fs::create_dir_all(themes_root).map_err(|error| ThemeError::io("创建主题目录失败", error))?;
    sweep_leftovers(themes_root);
    let mut report = validated.report.clone();
    if !disk::ensure_space(themes_root, scan.declared_total)? {
        report.warnings.push(ThemeIssue::new(
            codes::WARN_DISK_CHECK_SKIPPED,
            "这个系统上没有检查磁盘剩余空间",
            None,
        ));
    }

    let staging = Staging::new(themes_root.join(format!(
        "{STAGING_PREFIX}{}",
        random_hex(STAGING_SUFFIX_HEX_LEN)
    )));
    let raw_dir = staging.0.join(STAGING_RAW_DIR);
    let theme_dir = staging.0.join(STAGING_THEME_DIR);
    reporter.emit(ThemeImportStage::Extract, 0, package_len, None, true);
    let extracted = extract(package, package_len, &raw_dir, cancel, &mut reporter)?;
    check_extracted(&scan, &extracted)?;

    reporter.emit(ThemeImportStage::Verify, 0, scan.declared_total, None, true);
    let total = scan.declared_total;
    let mut on_asset = |done: u64, entry: &str| {
        reporter.emit(ThemeImportStage::Verify, done, total, Some(entry), false);
    };
    let materialized = materialize(
        MaterializeInput {
            raw_dir: &raw_dir,
            theme_dir: &theme_dir,
            refs: &validated.refs,
            extracted: &extracted,
            cancel,
            progress: &mut on_asset,
        },
        &mut report,
    )?;
    check_cancel(cancel)?;

    let theme_id = match replace_theme_id {
        Some(theme_id) => theme_id.to_string(),
        None => new_theme_id(),
    };
    let mut manifest = validated.manifest;
    rewrite_refs(&mut manifest, &materialized.hashes)?;
    manifest.id = Some(theme_id.clone());
    let meta = ThemeMeta {
        schema_version: META_SCHEMA_VERSION,
        theme_id: theme_id.clone(),
        imported_at_ms: super::now_ms(),
        source,
        package_sha256,
        package_bytes: package_len,
        author_theme_id,
        assets: materialized.assets,
        report,
    };
    store::write_json(&theme_dir.join(MANIFEST_FILE), &manifest)?;
    store::write_json(&theme_dir.join(META_FILE), &meta)?;

    reporter.emit(ThemeImportStage::Commit, total, total, None, true);
    check_cancel(cancel)?;
    commit(
        themes_root,
        &theme_dir,
        &theme_id,
        replace_theme_id.is_some(),
    )?;
    drop(staging);
    Ok(theme_id)
}

fn hash_package(
    package: &Path,
    package_len: u64,
    cancel: &AtomicBool,
    reporter: &mut Reporter<'_>,
) -> ThemeResult<String> {
    let file = fs::File::open(package).map_err(unreadable)?;
    let mut on_read =
        |done: u64| reporter.emit(ThemeImportStage::Scan, done, package_len, None, false);
    let mut reader = ProgressReader::new(file, cancel, &mut on_read);
    let result = digest_reader(&mut reader);
    check_cancel(cancel)?;
    let (_, digest) = result.map_err(unreadable)?;
    Ok(to_hex(&digest))
}

/// 中央目录预检 + manifest 解析与校验；有错误整包拒（导入不收「有错但能凑合」的包）。
pub fn precheck(package: &Path, app_version: &str) -> ThemeResult<(PackageScan, Validated)> {
    let file = fs::File::open(package).map_err(unreadable)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| ThemeError::new(codes::PACKAGE_INVALID, "主题包无法解析"))?;
    let scan = scan_archive(&mut archive)?;
    let manifest = parse_manifest(&scan.manifest)?;
    let validated = validate_manifest(manifest, &scan.names(), app_version);
    if let Some(error) = first_error(&validated.errors) {
        return Err(error);
    }
    Ok((scan, validated))
}

fn ensure_replaceable(
    themes_root: &Path,
    theme_id: &str,
    author_theme_id: Option<&str>,
) -> ThemeResult<()> {
    validate_theme_id(theme_id)?;
    let meta = store::read_meta(&themes_root.join(theme_id))?;
    match (meta.author_theme_id.as_deref(), author_theme_id) {
        (Some(existing), Some(incoming)) if existing == incoming => Ok(()),
        _ => Err(ThemeError::new(
            codes::REPLACE_MISMATCH,
            "只能用同作者同 id 的新版本更新已有主题",
        )),
    }
}

/// 新主题直接 rename；更新已有主题时旧目录先改名成 `.trash-*`，换上新目录后再删，
/// 换失败就把旧目录改回来。
fn commit(themes_root: &Path, theme_dir: &Path, theme_id: &str, replace: bool) -> ThemeResult<()> {
    let target = themes_root.join(theme_id);
    if !replace {
        return fs::rename(theme_dir, &target)
            .map_err(|error| ThemeError::io("保存主题失败", error));
    }
    let trash = themes_root.join(format!(
        "{TRASH_PREFIX}{}",
        random_hex(STAGING_SUFFIX_HEX_LEN)
    ));
    fs::rename(&target, &trash).map_err(|error| ThemeError::io("替换旧主题失败", error))?;
    if let Err(error) = fs::rename(theme_dir, &target) {
        let _ = fs::rename(&trash, &target);
        return Err(ThemeError::io("保存主题失败", error));
    }
    let _ = fs::remove_dir_all(&trash);
    Ok(())
}
