use super::error::SkillInstallError;
use super::limits::StagingLimits;
use super::progress::{ProgressReporter, PHASE_EXTRACTING, PHASE_VERIFYING};
use super::remote::{download_to_file, github_archive_url, validate_https_url};
use super::types::{SkillInstallFile, SkillInstallRisk, SkillInstallRiskLevel, SkillInstallSource};
use crate::security::archive_extract;
use crate::security::stream_digest::copy_and_hash;
use digest::{
    confirm_table, describe, join_relative, subtree_hash, DigestTable, FileDigest, ROOT_RELATIVE,
};
use std::fs;
use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};

#[path = "staging_digest.rs"]
pub(super) mod digest;

const SKILL_MANIFEST: &str = "SKILL.md";
/// 远程归档先流式落到 preview 目录下这个临时文件，解包后立即删除（Q-75）。
const DOWNLOAD_FILE_NAME: &str = "download.zip";

pub(super) struct PreparedSource {
    pub root: PathBuf,
    pub source_hash: String,
    pub candidates: Vec<PreparedCandidate>,
}

#[derive(Clone)]
pub(super) struct PreparedCandidate {
    pub id: String,
    pub relative_path: String,
    pub path: PathBuf,
    pub candidate_hash: String,
    pub files: Vec<SkillInstallFile>,
    pub risks: Vec<SkillInstallRisk>,
}

/// 落 staging 并建摘要表。只有下载留在异步上下文；复制、解包、算哈希、发现候选都在
/// 阻塞线程池里做（Q-75：5 万个文件时不占用异步运行时线程）。
pub(super) async fn prepare_source(
    source: &SkillInstallSource,
    staging_dir: &Path,
    limits: StagingLimits,
) -> Result<PreparedSource, SkillInstallError> {
    tokio::fs::create_dir_all(staging_dir).await?;
    let remote = match source {
        SkillInstallSource::HttpsArchive { url } => Some(validate_https_url(url)?),
        SkillInstallSource::GithubRepo { url, reference } => {
            Some(github_archive_url(url, reference.as_deref())?)
        }
        SkillInstallSource::LocalDirectory { .. } | SkillInstallSource::LocalZip { .. } => None,
    };
    let downloaded = match remote {
        Some(url) => {
            let path = staging_dir.join(DOWNLOAD_FILE_NAME);
            download_to_file(url, &path, limits.max_archive_bytes).await?;
            Some(path)
        }
        None => None,
    };
    let source = source.clone();
    let staging_dir = staging_dir.to_path_buf();
    tokio::task::spawn_blocking(move || {
        prepare_blocking(&source, downloaded.as_deref(), &staging_dir, limits)
    })
    .await
    .map_err(|error| SkillInstallError::Io(std::io::Error::other(error.to_string())))?
}

fn prepare_blocking(
    source: &SkillInstallSource,
    downloaded: Option<&Path>,
    staging_dir: &Path,
    limits: StagingLimits,
) -> Result<PreparedSource, SkillInstallError> {
    let source_root = staging_dir.join("source");
    let table = match (source, downloaded) {
        (SkillInstallSource::LocalDirectory { path }, _) => {
            let source_path = canonical_source(path, true)?;
            fs::create_dir_all(&source_root)?;
            copy_directory_limited(&source_path, &source_root, limits)?
        }
        (SkillInstallSource::LocalZip { path }, _) => {
            extract_zip_file(&canonical_source(path, false)?, &source_root, limits)?
        }
        (_, Some(archive)) => {
            let result = extract_zip_file(archive, &source_root, limits);
            let _ = fs::remove_file(archive);
            result?
        }
        (_, None) => return Err(SkillInstallError::InvalidSource),
    };
    let table = confirm_table(&source_root, table)?;
    let candidates = discover_candidates(&source_root, &table)?;
    Ok(PreparedSource {
        root: source_root,
        source_hash: subtree_hash(&table, ""),
        candidates,
    })
}

fn canonical_source(path: &str, require_directory: bool) -> Result<PathBuf, SkillInstallError> {
    let path = Path::new(path);
    let source_metadata =
        fs::symlink_metadata(path).map_err(|_| SkillInstallError::SourceUnavailable)?;
    if source_metadata.file_type().is_symlink() {
        return Err(SkillInstallError::SymlinkRejected);
    }
    let canonical = fs::canonicalize(path).map_err(|_| SkillInstallError::SourceUnavailable)?;
    let metadata =
        fs::symlink_metadata(&canonical).map_err(|_| SkillInstallError::SourceUnavailable)?;
    if metadata.file_type().is_symlink()
        || (require_directory && !metadata.is_dir())
        || (!require_directory && !metadata.is_file())
    {
        return Err(SkillInstallError::InvalidSource);
    }
    Ok(canonical)
}

/// 直接从文件句柄流式解包，不把整包读进内存；大小以打开后的句柄为准。
fn extract_zip_file(
    archive: &Path,
    destination: &Path,
    limits: StagingLimits,
) -> Result<DigestTable, SkillInstallError> {
    let file = fs::File::open(archive).map_err(|_| SkillInstallError::SourceUnavailable)?;
    let archive_len = file
        .metadata()
        .map_err(|_| SkillInstallError::SourceUnavailable)?
        .len();
    extract_archive_limited(
        std::io::BufReader::new(file),
        archive_len,
        destination,
        limits,
    )
}

/// 解包到 `destination`，经共享核心 `security::archive_extract`（Q136-A7）。`archive_len` 是
/// 压缩包字节数；条目数按 `archive.len()` 计（含目录条目）；单文件与总量都按实际写出的字节计，
/// 不信任 zip 头声明的 size（原先总量按声明累加，声明 0 字节即可绕过）。压缩比只在预设
/// 给了上限时检查（企业下行预设不检查）。失败时 `destination` 被删除。写出时顺手算好每个
/// 文件的 sha256 填进摘要表（Q-75），解包后不再重读。
fn extract_archive_limited<R: Read + Seek>(
    reader: R,
    archive_len: u64,
    destination: &Path,
    limits: StagingLimits,
) -> Result<DigestTable, SkillInstallError> {
    let mut table = DigestTable::new();
    let mut reporter: Option<ProgressReporter> = None;
    archive_extract::extract_all_observed(
        reader,
        archive_len,
        destination,
        &limits.extract_limits(),
        |file| {
            let (total, size, sha256) = (file.total as u64, file.size, file.sha256);
            reporter
                .get_or_insert_with(|| ProgressReporter::new(PHASE_EXTRACTING, total))
                .tick(file.index as u64);
            let relative = normalize_relative(file.relative);
            table.insert(relative, FileDigest { size, sha256 });
        },
    )?;
    if let Some(mut progress) = reporter {
        progress.finish();
    }
    Ok(table)
}

/// 本地目录复制：先只看元数据走一遍做全部上限检查（不合规时一个字节都不复制），再逐个
/// 文件边复制边算 sha256（源文件只读一遍）。复制时再按实际字节数核一次上限，防止两遍
/// 之间源文件变大。
fn copy_directory_limited(
    source: &Path,
    destination: &Path,
    limits: StagingLimits,
) -> Result<DigestTable, SkillInstallError> {
    let mut planned = Vec::new();
    let mut total_size = 0u64;
    plan_directory_copy(
        source,
        source,
        destination,
        &limits,
        &mut planned,
        &mut total_size,
    )?;
    let total = planned.len() as u64;
    let mut reporter = ProgressReporter::new(PHASE_VERIFYING, total);
    let mut table = DigestTable::new();
    let mut copied = 0u64;
    for (index, relative) in planned.iter().enumerate() {
        let input = fs::File::open(source.join(relative))?;
        let mut limited = input.take(limits.max_single_file_bytes.saturating_add(1));
        let mut output = fs::File::create(destination.join(relative))?;
        let (size, sha256) = copy_and_hash(&mut limited, &mut output)?;
        if size > limits.max_single_file_bytes {
            return Err(SkillInstallError::FileTooLarge);
        }
        copied = copied.saturating_add(size);
        if copied > limits.max_expanded_bytes {
            return Err(SkillInstallError::ExpandedSizeTooLarge);
        }
        table.insert(normalize_relative(relative), FileDigest { size, sha256 });
        reporter.tick(index as u64 + 1);
    }
    reporter.finish();
    Ok(table)
}

/// 只看元数据的遍历：检查符号链接、路径、文件数、单文件与总量上限，建好目录，
/// 把要复制的普通文件相对路径收进 `planned`。
fn plan_directory_copy(
    root: &Path,
    current: &Path,
    destination: &Path,
    limits: &StagingLimits,
    planned: &mut Vec<PathBuf>,
    total_size: &mut u64,
) -> Result<(), SkillInstallError> {
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let metadata = fs::symlink_metadata(entry.path())?;
        if metadata.file_type().is_symlink() {
            return Err(SkillInstallError::SymlinkRejected);
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .map_err(|_| SkillInstallError::UnsafePath)?
            .to_path_buf();
        validate_relative_path(&relative)?;
        if metadata.is_dir() {
            fs::create_dir_all(destination.join(&relative))?;
            plan_directory_copy(
                root,
                &entry.path(),
                destination,
                limits,
                planned,
                total_size,
            )?;
        } else if metadata.is_file() {
            if planned.len() >= limits.max_files {
                return Err(SkillInstallError::TooManyFiles);
            }
            if metadata.len() > limits.max_single_file_bytes {
                return Err(SkillInstallError::FileTooLarge);
            }
            *total_size = total_size.saturating_add(metadata.len());
            if *total_size > limits.max_expanded_bytes {
                return Err(SkillInstallError::ExpandedSizeTooLarge);
            }
            planned.push(relative);
        }
    }
    Ok(())
}

fn validate_relative_path(path: &Path) -> Result<(), SkillInstallError> {
    if path.as_os_str().is_empty() || path.is_absolute() {
        return Err(SkillInstallError::UnsafePath);
    }
    for component in path.components() {
        if !matches!(component, Component::Normal(_)) {
            return Err(SkillInstallError::UnsafePath);
        }
    }
    Ok(())
}

/// 从摘要表发现候选：每个含 `SKILL.md` 的目录是一个候选；同目录大小写变体、候选互相
/// 嵌套都视为歧义。候选哈希、文件清单与风险都从表推导，不再读文件。
fn discover_candidates(
    root: &Path,
    table: &DigestTable,
) -> Result<Vec<PreparedCandidate>, SkillInstallError> {
    let mut manifest_dirs = Vec::new();
    let mut case_folded_dirs = std::collections::HashMap::<String, usize>::new();
    for relative in table.keys() {
        let (parent, file_name) = relative.rsplit_once('/').unwrap_or(("", relative.as_str()));
        if file_name.eq_ignore_ascii_case(SKILL_MANIFEST) {
            *case_folded_dirs.entry(parent.to_lowercase()).or_default() += 1;
            if file_name == SKILL_MANIFEST {
                manifest_dirs.push((join_relative(root, parent), parent.to_string()));
            }
        }
    }
    if case_folded_dirs.values().any(|count| *count > 1) {
        return Err(SkillInstallError::ManifestAmbiguous);
    }
    if manifest_dirs.is_empty() {
        return Err(SkillInstallError::ManifestMissing);
    }
    manifest_dirs.sort();
    for (index, (left, _)) in manifest_dirs.iter().enumerate() {
        if manifest_dirs
            .iter()
            .skip(index + 1)
            .any(|(right, _)| right.starts_with(left))
        {
            return Err(SkillInstallError::ManifestAmbiguous);
        }
    }

    let mut candidates = Vec::with_capacity(manifest_dirs.len());
    for (index, (path, parent)) in manifest_dirs.into_iter().enumerate() {
        let files = describe(table, &parent);
        let risks = detect_risks(&files);
        let relative_path = if parent.is_empty() {
            ROOT_RELATIVE.to_string()
        } else {
            parent.clone()
        };
        candidates.push(PreparedCandidate {
            id: format!("candidate-{}", index + 1),
            relative_path,
            candidate_hash: subtree_hash(table, &parent),
            path,
            files,
            risks,
        });
    }
    Ok(candidates)
}

/// 风险识别只看扩展名，不读文件内容。
fn detect_risks(files: &[SkillInstallFile]) -> Vec<SkillInstallRisk> {
    let executable_extensions = crate::security::exec_guard::SKILL_RISK_EXTENSIONS;
    let executable_count = files
        .iter()
        .filter(|file| {
            Path::new(&file.path)
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|extension| {
                    executable_extensions
                        .iter()
                        .any(|blocked| extension.eq_ignore_ascii_case(blocked))
                })
        })
        .count();
    if executable_count == 0 {
        Vec::new()
    } else {
        vec![SkillInstallRisk {
            code: "SKILL_INSTALL_EXECUTABLE_CONTENT".to_string(),
            level: SkillInstallRiskLevel::High,
            message: format!("候选包含 {executable_count} 个可执行或脚本文件"),
        }]
    }
}

fn normalize_relative(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
#[path = "staging_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "staging_limits_tests.rs"]
mod limits_tests;
