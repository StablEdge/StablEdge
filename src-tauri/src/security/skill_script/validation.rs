use super::error::SkillScriptError;
use super::types::{SealedScriptExecuteRequest, SkillScriptExecuteRequest};
use crate::commands::skills::db::{find_skill_by_name, SkillRow};
use crate::security::sandbox::SANDBOX_MAX_TIMEOUT_SECS;
use std::path::{Path, PathBuf};

const MAX_ARGV_ITEMS: usize = 64;
const MAX_ARG_BYTES: usize = 8 * 1024;
const MAX_TOTAL_ARG_BYTES: usize = 64 * 1024;
const MAX_NETWORK_HOSTS: usize = 16;
const MAX_NETWORK_HOST_BYTES: usize = 253;

pub(super) fn validate_request(
    request: &SkillScriptExecuteRequest,
) -> Result<(), SkillScriptError> {
    validate_identity(
        &request.thread_id,
        &request.skill_name,
        &request.expected_dir_hash,
    )?;
    if request.tool_call_id.trim().is_empty()
        || request.timeout_seconds == 0
        || request.timeout_seconds > SANDBOX_MAX_TIMEOUT_SECS
        || request.argv.len() > MAX_ARGV_ITEMS
        || request.argv.iter().any(|value| value.len() > MAX_ARG_BYTES)
        || request.argv.iter().map(String::len).sum::<usize>() > MAX_TOTAL_ARG_BYTES
    {
        return Err(SkillScriptError::InvalidRequest);
    }
    validate_network_hosts(&request.network_hosts)
}

/// sealed 请求：uuid 合法、逻辑路径在 `scripts/` 内、argv / timeout 与本地 Skill 同限。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn validate_sealed_request(
    request: &SealedScriptExecuteRequest,
) -> Result<(), SkillScriptError> {
    if request.thread_id.trim().is_empty()
        || request.tool_call_id.trim().is_empty()
        || uuid::Uuid::parse_str(request.skill_uuid.trim()).is_err()
        || uuid::Uuid::parse_str(request.version_uuid.trim()).is_err()
        || request.timeout_seconds == 0
        || request.timeout_seconds > SANDBOX_MAX_TIMEOUT_SECS
        || request.argv.len() > MAX_ARGV_ITEMS
        || request.argv.iter().any(|value| value.len() > MAX_ARG_BYTES)
        || request.argv.iter().map(String::len).sum::<usize>() > MAX_TOTAL_ARG_BYTES
    {
        return Err(SkillScriptError::InvalidRequest);
    }
    if !super::script_path::is_valid_script_path(request.path.trim()) {
        return Err(SkillScriptError::OutsideScripts);
    }
    Ok(())
}

/// sealed Skill 的联网声明只当作「要联网」的信号（拿不到 WFP lease 时报错而不是断网跑），
/// 不再决定能否联网。这里只按数量 / 长度截断，写了 localhost 或 IP 也不会让整份声明作废。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn sanitize_declared_hosts(hosts: Vec<String>) -> Vec<String> {
    hosts
        .into_iter()
        .filter(|host| !host.is_empty() && host.len() <= MAX_NETWORK_HOST_BYTES)
        .take(MAX_NETWORK_HOSTS)
        .collect()
}

pub(super) fn validate_identity(
    thread: &str,
    name: &str,
    hash: &str,
) -> Result<(), SkillScriptError> {
    if thread.trim().is_empty() || name.trim().is_empty() || hash.len() != 64 {
        return Err(SkillScriptError::InvalidRequest);
    }
    Ok(())
}

/// 声明不再起闸门作用：只保留请求体积上限（条数 / 单条长度），不再按形状拒收
/// localhost、IP、端口或通配符——否则一条「不合规」的声明就会让整次运行失败。
fn validate_network_hosts(hosts: &[String]) -> Result<(), SkillScriptError> {
    if hosts.len() > MAX_NETWORK_HOSTS
        || hosts.iter().any(|host| host.len() > MAX_NETWORK_HOST_BYTES)
    {
        return Err(SkillScriptError::NetworkHostInvalid);
    }
    Ok(())
}

pub(super) fn find_skill(user_root: &Path, name: &str) -> Result<SkillRow, SkillScriptError> {
    find_skill_by_name(user_root, name)
        .map_err(|_| SkillScriptError::NotFound)?
        .ok_or(SkillScriptError::NotFound)
}

pub(super) fn canonical_skill_root(skill: &SkillRow) -> Result<PathBuf, SkillScriptError> {
    Path::new(&skill.source_path)
        .canonicalize()
        .map_err(|_| SkillScriptError::PathInvalid)
}

pub(super) fn skill_manifest_name(root: &Path) -> Option<String> {
    let content = std::fs::read_to_string(root.join("SKILL.md")).ok()?;
    let frontmatter = content.strip_prefix("---")?.split_once("\n---")?.0;
    let value = serde_yaml::from_str::<serde_yaml::Value>(frontmatter).ok()?;
    value.get("name")?.as_str().map(str::to_owned)
}

/// 不读文件内容的前置校验，返回 canonical 源目录。目录内容 hash 由运行快照缓存
/// （`snapshot_cache`）核对，调用方拿到快照后再消费内置授权。
pub(super) fn validate_skill(
    user_root: &Path,
    skill: &SkillRow,
    request: &SkillScriptExecuteRequest,
) -> Result<PathBuf, SkillScriptError> {
    if !skill.enabled {
        return Err(SkillScriptError::Disabled);
    }
    if skill.dir_hash != request.expected_dir_hash {
        return Err(SkillScriptError::HashMismatch);
    }
    let canonical = canonical_skill_root(skill)?;
    if !skill.is_builtin {
        let skills_root = user_root
            .join(crate::state::paths::SKILLS)
            .canonicalize()
            .map_err(|_| SkillScriptError::PathInvalid)?;
        if !canonical.starts_with(skills_root.join("user"))
            && !canonical.starts_with(skills_root.join("plugins"))
        {
            return Err(SkillScriptError::PathInvalid);
        }
    }
    Ok(canonical)
}

pub(super) fn resolve_script(root: &Path, relative: &str) -> Result<PathBuf, SkillScriptError> {
    let normalized = relative.trim().replace('\\', "/");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.starts_with('~')
        || normalized.contains(':')
        || normalized
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(SkillScriptError::PathInvalid);
    }
    let scripts = root
        .join("scripts")
        .canonicalize()
        .map_err(|_| SkillScriptError::OutsideScripts)?;
    let candidate = root
        .join(normalized)
        .canonicalize()
        .map_err(|_| SkillScriptError::PathInvalid)?;
    let metadata =
        std::fs::symlink_metadata(&candidate).map_err(|_| SkillScriptError::PathInvalid)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(SkillScriptError::PathInvalid);
    }
    if !candidate.starts_with(scripts) {
        return Err(SkillScriptError::OutsideScripts);
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_hosts_are_no_longer_a_gate_for_any_shape() {
        for value in [
            "api.example.com",
            "https://example.com",
            "example.com:443",
            "*.example.com",
            "127.0.0.1",
            "localhost",
            "::1",
            "user@example.com",
        ] {
            assert!(
                validate_network_hosts(&[value.to_string()]).is_ok(),
                "{value}"
            );
        }
    }

    #[test]
    fn network_hosts_keep_only_the_request_size_bounds() {
        let too_many = vec!["example.com".to_string(); MAX_NETWORK_HOSTS + 1];
        assert!(validate_network_hosts(&too_many).is_err());
        let too_long = "a".repeat(MAX_NETWORK_HOST_BYTES + 1);
        assert!(validate_network_hosts(&[too_long]).is_err());
    }

    #[test]
    fn declared_localhost_or_ip_no_longer_voids_the_whole_declaration() {
        let declared = vec!["localhost".to_string(), "10.0.0.8".to_string()];
        assert_eq!(sanitize_declared_hosts(declared.clone()), declared);
        let many = vec!["example.com".to_string(); MAX_NETWORK_HOSTS + 4];
        assert_eq!(sanitize_declared_hosts(many).len(), MAX_NETWORK_HOSTS);
    }

    #[test]
    fn script_path_must_be_regular_file_inside_scripts() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("scripts/nested")).unwrap();
        std::fs::write(root.path().join("scripts/nested/run.py"), b"x").unwrap();
        std::fs::write(root.path().join("outside.py"), b"x").unwrap();
        assert!(resolve_script(root.path(), "scripts/nested/run.py")
            .unwrap()
            .ends_with("run.py"));
        assert!(matches!(
            resolve_script(root.path(), "outside.py"),
            Err(SkillScriptError::OutsideScripts)
        ));
        assert!(matches!(
            resolve_script(root.path(), "scripts/../outside.py"),
            Err(SkillScriptError::PathInvalid)
        ));
    }
}
