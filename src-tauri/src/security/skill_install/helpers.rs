use super::{SkillInstallError, SkillInstallMetadata, PREVIEW_TTL};
use serde::Deserialize;
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SIDECAR_VALIDATE_PATH: &str = "/api/v1/skills/install/validate";
const SIDECAR_VALIDATE_TIMEOUT_SECS: u64 = 10;

#[derive(Debug, Deserialize)]
struct SidecarValidationData {
    metadata: SkillInstallMetadata,
}

#[derive(Debug, Deserialize)]
struct SidecarValidationEnvelope {
    data: SidecarValidationData,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum SidecarValidationResponse {
    Envelope(SidecarValidationEnvelope),
    Data(SidecarValidationData),
    Metadata(SkillInstallMetadata),
}

/// 请第 `generation` 代 sidecar 校验候选目录。这条路由只认宿主经私有管道自己发的请求
/// （`host_internal`），前端代发的一律 403；换代后回 `PIPE_PEER_GONE`，不会错发给新进程。
pub(super) async fn validate_with_sidecar(
    generation: u64,
    candidate_path: &Path,
) -> Result<SkillInstallMetadata, SkillInstallError> {
    #[derive(serde::Serialize)]
    struct Request<'a> {
        candidate_path: &'a str,
    }
    let path = candidate_path
        .to_str()
        .ok_or(SkillInstallError::CandidateInvalid)?;
    let client = crate::sidecar::SidecarHttp::with_timeout(Duration::from_secs(
        SIDECAR_VALIDATE_TIMEOUT_SECS,
    ))
    .pinned(generation)
    .host_internal();
    let response = client
        .post(SIDECAR_VALIDATE_PATH)
        .json(&Request {
            candidate_path: path,
        })
        .send()
        .await
        .map_err(|_| SkillInstallError::SidecarUnavailable)?;
    if !response.status().is_success() {
        return Err(SkillInstallError::SidecarValidationFailed);
    }
    let body = response
        .json::<SidecarValidationResponse>()
        .await
        .map_err(|_| SkillInstallError::SidecarValidationFailed)?;
    let metadata = match body {
        SidecarValidationResponse::Envelope(value) => value.data.metadata,
        SidecarValidationResponse::Data(value) => value.metadata,
        SidecarValidationResponse::Metadata(value) => value,
    };
    if metadata.name.trim().is_empty() {
        return Err(SkillInstallError::SidecarValidationFailed);
    }
    Ok(metadata)
}

pub(super) fn move_candidate_to_stage(
    source: &Path,
    stage: &Path,
) -> Result<(), SkillInstallError> {
    if stage.exists() {
        fs::remove_dir_all(stage)?;
    }
    fs::rename(source, stage)?;
    Ok(())
}

pub(super) fn rollback_switch(
    destination: &Path,
    backup: &Path,
    original_candidate: &Path,
    destination_existed: bool,
) -> bool {
    if let Some(parent) = original_candidate.parent() {
        if fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    if destination.exists() && fs::rename(destination, original_candidate).is_err() {
        return false;
    }
    if destination_existed && backup.exists() && fs::rename(backup, destination).is_err() {
        return false;
    }
    true
}

pub(super) fn safe_skill_name(value: &str) -> Result<String, SkillInstallError> {
    let mut result = String::new();
    let mut last_dash = false;
    for character in value.trim().chars() {
        let accepted = character.is_alphanumeric() || matches!(character, '-' | '_' | '.');
        if accepted {
            result.push(character);
            last_dash = false;
        } else if character.is_whitespace() && !last_dash {
            result.push('-');
            last_dash = true;
        } else {
            return Err(SkillInstallError::InvalidSkillName);
        }
        if result.chars().count() > 80 {
            return Err(SkillInstallError::InvalidSkillName);
        }
    }
    if result.is_empty() || matches!(result.as_str(), "." | "..") {
        return Err(SkillInstallError::InvalidSkillName);
    }
    Ok(result)
}

pub(super) fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub(super) fn hash_log_prefix(hash: &str) -> &str {
    hash.get(..12).unwrap_or(hash)
}

pub(super) fn count_skill_manifests(root: &Path) -> u32 {
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| {
            let path = entry.path();
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                return 0;
            };
            if metadata.file_type().is_symlink() {
                0
            } else if metadata.is_dir() {
                count_skill_manifests(&path)
            } else if path.file_name().and_then(|value| value.to_str()) == Some("SKILL.md") {
                1
            } else {
                0
            }
        })
        .sum()
}

pub(super) fn cleanup_stale_preview_dirs(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_expired = entry
            .metadata()
            .ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > PREVIEW_TTL);
        if is_expired && path.is_dir() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_name_rejects_path_separators() {
        assert!(safe_skill_name("../escape").is_err());
        assert!(safe_skill_name("folder/name").is_err());
        assert_eq!(safe_skill_name("My Skill").expect("name"), "My-Skill");
    }

    #[test]
    fn rollback_restores_previous_destination() {
        let temp = tempfile::tempdir().expect("tempdir");
        let destination = temp.path().join("skill");
        let backup = temp.path().join(".skill.backup");
        let candidate = temp.path().join("preview").join("skill");
        fs::create_dir_all(&destination).expect("destination");
        fs::write(destination.join("new"), "new").expect("new");
        fs::create_dir_all(&backup).expect("backup");
        fs::write(backup.join("old"), "old").expect("old");
        assert!(rollback_switch(&destination, &backup, &candidate, true));
        assert!(destination.join("old").exists());
        assert!(candidate.join("new").exists());
    }

    /// 把目录的 mtime 改到 `when`（Windows 打开目录需要 backup semantics 与写属性权限）。
    fn set_dir_mtime(dir: &Path, when: SystemTime) {
        let mut options = fs::OpenOptions::new();
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
            const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
            options
                .access_mode(FILE_WRITE_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
        }
        #[cfg(not(windows))]
        options.read(true);
        let handle = options.open(dir).expect("open dir");
        handle.set_modified(when).expect("set mtime");
    }

    /// Q-81：市场 / 第三方下载的 `dl-*` 临时目录与预览同在 staging 根下；进程崩溃留下的
    /// 残留由启动 / 换绑账号时的这次清理按 PREVIEW_TTL 回收，刚建的保留。
    #[test]
    fn stale_download_dir_is_reclaimed_and_fresh_one_kept() {
        let root = tempfile::tempdir().expect("staging root");
        let crashed = root.path().join("dl-crashed");
        let fresh = root.path().join("dl-fresh");
        for dir in [&crashed, &fresh] {
            fs::create_dir_all(dir).expect("dl dir");
            fs::write(dir.join("archive.zip"), b"partial").expect("partial archive");
        }
        let expired = SystemTime::now() - PREVIEW_TTL - Duration::from_secs(60);
        set_dir_mtime(&crashed, expired);
        cleanup_stale_preview_dirs(root.path());
        assert!(!crashed.exists(), "过期的 dl-* 残留必须回收");
        assert!(fresh.join("archive.zip").exists(), "刚建的 dl-* 必须保留");
    }
}

#[cfg(test)]
#[path = "validate_tests.rs"]
mod validate_tests;
