//! Host-managed Agent Skill slice for plugin packages.
//!
//! Plugin skills are deliberately data-only: one `payload/agent/SKILL.md`,
//! mounted under `skills/plugins/<plugin_id>/` and activated by a Host-owned
//! sibling marker.  The marker keeps an installed-but-disabled plugin out of
//! the sidecar registry without modifying package contents.

use serde_yaml::Value;
use std::path::{Path, PathBuf};

use super::constants::PACKAGE_EXTRACT_LIMITS;
use super::manifest::PluginManifest;
use crate::security::archive_extract::{self, ArchiveExtractError};

pub const MAX_SKILL_BYTES: u64 = 64 * 1024;
const PLUGINS_DIR: &str = "plugins";

#[derive(Debug, thiserror::Error)]
pub enum PluginSkillError {
    #[error("plugin skill package is invalid")]
    Invalid,
    #[error("plugin skill IO failed")]
    Io(#[from] std::io::Error),
}

/// Read the optional shape without coupling this slice to the manifest schema
/// landing order. Once `agent_integration.skill_entrypoint` is added to
/// `PluginManifest`, its normal serde representation is consumed here.
pub fn skill_entrypoint(manifest: &PluginManifest) -> Option<String> {
    let value = serde_json::to_value(manifest).ok()?;
    if let Some(entrypoint) = value
        .get("agent_integration")
        .and_then(serde_json::Value::as_object)
        .and_then(|integration| integration.get("skill_entrypoint"))
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
    {
        return Some(entrypoint);
    }
    value
        .get("contributions")?
        .get("skills")?
        .as_array()?
        .first()?
        .get("entrypoint")?
        .as_str()
        .map(str::to_owned)
}

pub fn validate_zip(
    bytes: &[u8],
    manifest: &PluginManifest,
) -> Result<Option<Vec<u8>>, PluginSkillError> {
    let Some(entrypoint) = skill_entrypoint(manifest) else {
        return Ok(None);
    };
    let entrypoint = entrypoint.replace('\\', "/");
    if !entrypoint.starts_with("payload/agent/") || !entrypoint.ends_with(".md") {
        return Err(PluginSkillError::Invalid);
    }

    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| PluginSkillError::Invalid)?;
    let mut skill = None;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| PluginSkillError::Invalid)?;
        let relative = file
            .enclosed_name()
            .ok_or(PluginSkillError::Invalid)?
            .to_string_lossy()
            .replace('\\', "/");
        if !relative.starts_with("payload/agent/") || file.is_dir() {
            continue;
        }
        if relative != entrypoint || is_symlink(&file) || skill.is_some() {
            return Err(PluginSkillError::Invalid);
        }
        // 按实际读出字节限长（Q136-A7）；原先先信 zip 头声明再 `read_to_end`，虚报可撑爆内存。
        let raw = archive_extract::read_entry_limited(
            &mut file,
            bytes.len() as u64,
            MAX_SKILL_BYTES,
            PACKAGE_EXTRACT_LIMITS.max_compression_ratio,
        )
        .map_err(|error| match error {
            ArchiveExtractError::Io(error) => PluginSkillError::Io(error),
            _ => PluginSkillError::Invalid,
        })?;
        validate_frontmatter(&raw, &format!("plugin.{}", manifest.plugin_id))?;
        skill = Some(raw);
    }
    skill.map(Some).ok_or(PluginSkillError::Invalid)
}

fn is_symlink(file: &zip::read::ZipFile<'_>) -> bool {
    file.unix_mode()
        .is_some_and(|mode| mode & 0o170000 == 0o120000)
}

fn validate_frontmatter(raw: &[u8], expected_name: &str) -> Result<(), PluginSkillError> {
    let content = std::str::from_utf8(raw).map_err(|_| PluginSkillError::Invalid)?;
    let normalized = content.replace("\r\n", "\n");
    let rest = normalized
        .strip_prefix("---\n")
        .ok_or(PluginSkillError::Invalid)?;
    let (frontmatter, _) = rest.split_once("\n---").ok_or(PluginSkillError::Invalid)?;
    let value: Value = serde_yaml::from_str(frontmatter).map_err(|_| PluginSkillError::Invalid)?;
    let map = value.as_mapping().ok_or(PluginSkillError::Invalid)?;
    let name = map
        .get(Value::String("name".to_string()))
        .and_then(Value::as_str)
        .filter(|name| *name == expected_name)
        .ok_or(PluginSkillError::Invalid)?;
    let _ = name;
    let allowed = map
        .get(Value::String("allowed-tools".to_string()))
        .ok_or(PluginSkillError::Invalid)?;
    let allowed_names = ["plugin_workspace", "plugin_worker"];
    let valid = match allowed {
        Value::String(tool) => allowed_names.contains(&tool.as_str()),
        Value::Sequence(tools) => {
            !tools.is_empty()
                && tools.len() <= allowed_names.len()
                && tools.iter().all(|tool| {
                    tool.as_str()
                        .is_some_and(|name| allowed_names.contains(&name))
                })
                && tools
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<std::collections::HashSet<_>>()
                    .len()
                    == tools.len()
        }
        _ => false,
    };
    if !valid {
        return Err(PluginSkillError::Invalid);
    }
    Ok(())
}

pub fn root(skills_dir: &Path) -> PathBuf {
    skills_dir.join(PLUGINS_DIR)
}

pub fn directory(skills_dir: &Path, plugin_id: &str) -> PathBuf {
    root(skills_dir).join(plugin_id)
}

fn marker(skills_dir: &Path, plugin_id: &str) -> PathBuf {
    root(skills_dir).join(format!(".{plugin_id}.enabled"))
}

pub fn stage(
    skills_dir: &Path,
    plugin_id: &str,
    skill: &[u8],
) -> Result<PathBuf, PluginSkillError> {
    let plugins = root(skills_dir);
    std::fs::create_dir_all(&plugins)?;
    let staging = plugins.join(format!(".{plugin_id}.staging"));
    if staging.exists() {
        std::fs::remove_dir_all(&staging)?;
    }
    std::fs::create_dir_all(&staging)?;
    std::fs::write(staging.join("SKILL.md"), skill)?;
    Ok(staging)
}

pub fn set_enabled(
    skills_dir: &Path,
    plugin_id: &str,
    enabled: bool,
) -> Result<(), PluginSkillError> {
    let marker = marker(skills_dir, plugin_id);
    if enabled {
        if !directory(skills_dir, plugin_id).join("SKILL.md").is_file() {
            return Ok(());
        }
        std::fs::create_dir_all(root(skills_dir))?;
        let temporary = marker.with_extension("tmp");
        std::fs::write(&temporary, b"enabled\n")?;
        std::fs::rename(temporary, marker)?;
    } else if marker.exists() {
        std::fs::remove_file(marker)?;
    }
    Ok(())
}

pub fn is_enabled(skills_dir: &Path, plugin_id: &str) -> bool {
    marker(skills_dir, plugin_id).is_file()
}

pub struct Removal {
    skills_dir: PathBuf,
    plugin_id: String,
    destination: PathBuf,
    quarantine: PathBuf,
    was_enabled: bool,
}

impl Removal {
    pub fn begin(skills_dir: &Path, plugin_id: &str) -> Result<Self, PluginSkillError> {
        let destination = directory(skills_dir, plugin_id);
        let quarantine = root(skills_dir).join(format!(".{plugin_id}.uninstall"));
        let was_enabled = is_enabled(skills_dir, plugin_id);
        set_enabled(skills_dir, plugin_id, false)?;
        if quarantine.exists() {
            std::fs::remove_dir_all(&quarantine)?;
        }
        if destination.exists() {
            if let Err(error) = std::fs::rename(&destination, &quarantine) {
                if was_enabled {
                    let _ = set_enabled(skills_dir, plugin_id, true);
                }
                return Err(error.into());
            }
        }
        Ok(Self {
            skills_dir: skills_dir.to_path_buf(),
            plugin_id: plugin_id.to_string(),
            destination,
            quarantine,
            was_enabled,
        })
    }

    pub fn rollback(self) {
        if self.quarantine.exists() {
            let _ = std::fs::rename(&self.quarantine, &self.destination);
        }
        if self.was_enabled {
            let _ = set_enabled(&self.skills_dir, &self.plugin_id, true);
        }
    }

    pub fn commit(self) -> Result<(), PluginSkillError> {
        if self.quarantine.exists() {
            std::fs::remove_dir_all(self.quarantine)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_allows_only_plugin_workspace() {
        let valid = b"---\nname: demo\nallowed-tools:\n  - plugin_workspace\n---\nbody";
        assert!(validate_frontmatter(valid, "demo").is_ok());
        for invalid in [
            b"---\nname: demo\nallowed-tools: shell\n---\n".as_slice(),
            b"---\nname: demo\nallowed-tools: [plugin_workspace, shell]\n---\n".as_slice(),
            b"name: demo\nallowed-tools: plugin_workspace\n".as_slice(),
        ] {
            assert!(validate_frontmatter(invalid, "demo").is_err());
        }
    }

    #[test]
    fn activation_marker_is_outside_single_file_directory() {
        let temp = tempfile::tempdir().unwrap();
        let staged = stage(temp.path(), "com.example.demo", b"skill").unwrap();
        let destination = directory(temp.path(), "com.example.demo");
        std::fs::rename(staged, &destination).unwrap();
        set_enabled(temp.path(), "com.example.demo", true).unwrap();
        assert!(is_enabled(temp.path(), "com.example.demo"));
        assert_eq!(std::fs::read_dir(destination).unwrap().count(), 1);
        set_enabled(temp.path(), "com.example.demo", false).unwrap();
        assert!(!is_enabled(temp.path(), "com.example.demo"));
    }
}
