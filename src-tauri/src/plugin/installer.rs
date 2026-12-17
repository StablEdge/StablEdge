use ed25519_dalek::VerifyingKey;
use sha2::{Digest, Sha256};
use std::path::Path;

use super::constants::{MAX_MANIFEST_BYTES, PACKAGE_EXTRACT_LIMITS};
use crate::security::archive_extract::{self, ArchiveExtractError};

use super::layout;
use super::manifest::{ManifestError, PluginManifest};
use super::registry::PluginRegistry;
use super::registry_log::{log_registry_error, ops};
use super::skill::{self, PluginSkillError};
use super::trust::{trust_level_for_source, PluginInstallAttribution};

mod directory;
mod registry_tx;

const OFFICIAL_PUBLISHER_KEY: [u8; 32] = [
    46, 159, 50, 16, 130, 140, 252, 253, 211, 179, 45, 193, 50, 205, 50, 104, 69, 192, 199, 130,
    27, 253, 217, 30, 18, 30, 55, 12, 50, 168, 34, 185,
];

pub(crate) fn official_publisher_key() -> VerifyingKey {
    VerifyingKey::from_bytes(&OFFICIAL_PUBLISHER_KEY).expect("embedded official key is valid")
}

pub(crate) fn purge_legacy_knowledge_index(
    conn: &rusqlite::Connection,
    plugin_id: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM kb_chunk_fts WHERE chunk_id IN \
         (SELECT chunk_id FROM kb_chunk WHERE plugin_id=?1)",
        [plugin_id],
    )?;
    for table in ["kb_edge", "kb_chunk", "kb_document"] {
        conn.execute(
            &format!("DELETE FROM {table} WHERE plugin_id=?1"),
            [plugin_id],
        )?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy)]
pub enum InstallSource {
    Official,
    Developer,
    /// 安装包资源目录随附，来源即可信依据，不验签名。
    Builtin,
}

impl InstallSource {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Developer => "developer",
            Self::Builtin => SOURCE_BUILTIN,
        }
    }

    /// 保留名单只豁免宿主可信来源。调用方必须在 Official 验签成功后才使用结果。
    pub(crate) fn exempt_from_reserved_names(self) -> bool {
        matches!(self, Self::Official | Self::Builtin)
    }
}

pub(crate) const SOURCE_BUILTIN: &str = "builtin";

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginInstallGrantSelection {
    pub permission: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub worker: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum InstallError {
    #[error("{0}")]
    Manifest(#[from] ManifestError),
    #[error("plugin package is invalid")]
    InvalidPackage,
    #[error("plugin manifest is missing or unreadable")]
    InvalidManifest,
    #[error("plugin install IO failed")]
    Io(#[from] std::io::Error),
    #[error("plugin registry update failed")]
    Registry(#[from] rusqlite::Error),
    #[error("{0}")]
    Skill(#[from] PluginSkillError),
    #[error("plugin package exceeds the size limit")]
    PackageTooLarge,
    #[error("plugin publisher identity differs from the installed version")]
    PublisherChanged,
    #[error("plugin declares trusted workers that the user has not approved")]
    TrustedWorkerNotApproved,
}

#[allow(clippy::too_many_arguments)]
pub fn install_zip_attributed(
    registry: &PluginRegistry,
    plugin_root: &Path,
    data_root: &Path,
    skills_dir: &Path,
    zip_bytes: &[u8],
    source: InstallSource,
    installed_by: &PluginInstallAttribution,
    granted_optional_permissions: Option<&[PluginInstallGrantSelection]>,
    approve_trusted_workers: bool,
) -> Result<PluginManifest, InstallError> {
    install_zip_inner(
        registry,
        plugin_root,
        data_root,
        skills_dir,
        zip_bytes,
        source,
        Some(installed_by),
        granted_optional_permissions,
        approve_trusted_workers,
    )
}

pub(crate) fn install_builtin(
    registry: &PluginRegistry,
    plugin_root: &Path,
    data_root: &Path,
    skills_dir: &Path,
    zip_bytes: &[u8],
) -> Result<PluginManifest, InstallError> {
    install_zip_inner(
        registry,
        plugin_root,
        data_root,
        skills_dir,
        zip_bytes,
        InstallSource::Builtin,
        None,
        None,
        false,
    )
}

pub(crate) fn ensure_publisher_continuity(
    previous: Option<&super::registry::PluginRecord>,
    manifest: &PluginManifest,
    installed_by: Option<&PluginInstallAttribution>,
) -> Result<(), InstallError> {
    let changed = previous.is_some_and(|record| {
        let owner_changed = matches!(
            (&record.installed_by, installed_by),
            (Some(previous_owner), Some(next_owner)) if previous_owner.user_id != next_owner.user_id
        );
        record.manifest.publisher != manifest.publisher || owner_changed
    });
    if changed {
        Err(InstallError::PublisherChanged)
    } else {
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
fn install_zip_inner(
    registry: &PluginRegistry,
    plugin_root: &Path,
    data_root: &Path,
    skills_dir: &Path,
    zip_bytes: &[u8],
    source: InstallSource,
    installed_by: Option<&PluginInstallAttribution>,
    granted_optional_permissions: Option<&[PluginInstallGrantSelection]>,
    approve_trusted_workers: bool,
) -> Result<PluginManifest, InstallError> {
    let package_hash = format!("{:x}", Sha256::digest(zip_bytes));
    let manifest = manifest_from_zip(zip_bytes)?;
    manifest.ensure_app_compatible(env!("CARGO_PKG_VERSION"))?;
    validate_optional_grant_selection(&manifest, granted_optional_permissions)?;
    if !approve_trusted_workers && super::worker_policy_grants::manifest_requests_trusted(&manifest)
    {
        return Err(InstallError::TrustedWorkerNotApproved);
    }
    let skill_bytes = skill::validate_zip(zip_bytes, &manifest)?;
    let id = manifest.plugin_id.as_str();
    // 解包前先校验一次，发布者变了就不动盘；写注册表时会在事务里再校验一次。
    let previous = registry
        .get(id)
        .inspect_err(|error| log_registry_error(ops::INSTALL_LOOKUP, id, error))?;
    ensure_publisher_continuity(previous.as_ref(), &manifest, installed_by)?;
    let parent = plugin_root.join(&manifest.plugin_id);
    std::fs::create_dir_all(&parent)?;
    let staging = parent.join(format!(".{}.verify", manifest.version));
    if staging.exists() {
        std::fs::remove_dir_all(&staging)?;
    }
    std::fs::create_dir_all(&staging)?;
    if let Err(error) = extract(zip_bytes, &staging) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    let verified = (|| {
        manifest.verify_files(&staging)?;
        super::icon_validate::verify_declared_icon(&manifest, &staging)?;
        super::chat_chip::package::verify_contribution_resources(&manifest, &staging)?;
        if matches!(source, InstallSource::Official) {
            let key = VerifyingKey::from_bytes(&OFFICIAL_PUBLISHER_KEY)
                .map_err(|_| ManifestError::InvalidSignature)?;
            manifest.verify_signature(&key)?;
        }
        // Official 只有走到这里才已通过官方公钥验签；Builtin 随安装包分发。
        if !source.exempt_from_reserved_names() {
            manifest.ensure_unreserved_names()?;
        }
        Ok::<(), InstallError>(())
    })();
    if let Err(error) = verified {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    let destination =
        layout::package_version_dir(plugin_root, &manifest.plugin_id, &manifest.version)
            .map_err(|_| InstallError::InvalidPackage)?;
    let skill_destination = skill::directory(skills_dir, &manifest.plugin_id);
    let skill_staging = match skill_bytes.as_deref() {
        Some(raw) => Some(skill::stage(skills_dir, &manifest.plugin_id, raw)?),
        None => None,
    };
    let package_backup = destination.with_extension("install-backup");
    let skill_backup = skill::root(skills_dir).join(format!(".{}.backup", manifest.plugin_id));
    directory::switch(&staging, &destination, &package_backup)?;
    if let Err(error) =
        directory::switch_optional(skill_staging.as_deref(), &skill_destination, &skill_backup)
    {
        directory::rollback(&destination, &package_backup);
        return Err(error);
    }
    // Every package install starts disabled. Keep the materialized Skill but
    // remove its Host activation marker until plugin_enable commits.
    if let Err(error) = skill::set_enabled(skills_dir, &manifest.plugin_id, false) {
        directory::rollback(&skill_destination, &skill_backup);
        directory::rollback(&destination, &package_backup);
        return Err(error.into());
    }
    if let Err(error) = layout::ensure_plugin_data_layout(data_root, &manifest.plugin_id) {
        directory::rollback(&skill_destination, &skill_backup);
        directory::rollback(&destination, &package_backup);
        return Err(error.into());
    }
    let permissions = manifest.effective_permissions();
    let registry_write = registry_tx::RegistryWrite {
        manifest: &manifest,
        source: source.as_str(),
        trust_level: trust_level_for_source(source),
        package_hash: &package_hash,
        permissions: &permissions,
        installed_by,
        granted_optional_permissions,
    };
    // 四张表在同一个事务里，失败时 SQLite 已整体回滚，这里只需要退回目录。
    if let Err(error) = registry_tx::commit(registry, &registry_write) {
        directory::rollback(&skill_destination, &skill_backup);
        directory::rollback(&destination, &package_backup);
        return Err(error);
    }
    directory::remove_backup(&package_backup)?;
    directory::remove_backup(&skill_backup)?;
    Ok(manifest)
}

pub(crate) fn validate_optional_grant_selection(
    manifest: &PluginManifest,
    selection: Option<&[PluginInstallGrantSelection]>,
) -> Result<(), InstallError> {
    let Some(selection) = selection else {
        return Ok(());
    };
    let mut seen = std::collections::HashSet::new();
    for item in selection {
        let declared_optional = manifest.requested_permissions.iter().any(|request| {
            request.permission == item.permission
                && request.optional
                && if let Some(worker) = item.worker.as_deref() {
                    request.worker == worker
                        && worker == super::host_permissions::HOST_WORKER_ID
                        && super::host_permissions::is_supported(&request.permission)
                } else {
                    super::registry_permissions::is_workspace_scoped_permission(&request.permission)
                }
        });
        if !declared_optional || !seen.insert((item.worker.as_deref(), item.permission.as_str())) {
            return Err(InstallError::Manifest(ManifestError::InvalidField(
                "granted_optional_permissions",
            )));
        }
    }
    Ok(())
}

pub(crate) fn manifest_from_zip(bytes: &[u8]) -> Result<PluginManifest, InstallError> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| InstallError::InvalidPackage)?;
    let raw = {
        let mut file = archive
            .by_name(layout::MANIFEST_FILE)
            .map_err(|_| InstallError::InvalidManifest)?;
        archive_extract::read_entry_limited(
            &mut file,
            bytes.len() as u64,
            MAX_MANIFEST_BYTES,
            PACKAGE_EXTRACT_LIMITS.max_compression_ratio,
        )
        .map_err(|error| match error {
            ArchiveExtractError::Io(error) => InstallError::Io(error),
            _ => InstallError::InvalidManifest,
        })?
    };
    let manifest = PluginManifest::parse(&raw)?;
    validate_closed_file_set(&mut archive, &manifest)?;
    skill::validate_zip(bytes, &manifest)?;
    Ok(manifest)
}

fn validate_closed_file_set(
    archive: &mut zip::ZipArchive<std::io::Cursor<&[u8]>>,
    manifest: &PluginManifest,
) -> Result<(), InstallError> {
    let expected: std::collections::HashSet<String> = manifest
        .files
        .keys()
        .map(|path| path.replace('\\', "/"))
        .chain(std::iter::once(layout::MANIFEST_FILE.to_owned()))
        .collect();
    if archive.len() > expected.len() + 256 {
        return Err(InstallError::InvalidPackage);
    }
    let mut seen = std::collections::HashSet::new();
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|_| InstallError::InvalidPackage)?;
        if file.is_dir() {
            continue;
        }
        let path = file
            .enclosed_name()
            .ok_or(InstallError::InvalidPackage)?
            .to_string_lossy()
            .replace('\\', "/");
        if !expected.contains(&path) || !seen.insert(path) {
            return Err(InstallError::InvalidPackage);
        }
    }
    if seen != expected {
        return Err(InstallError::InvalidPackage);
    }
    Ok(())
}

/// 经共享核心解包（Q136-A7）：总量、条目数、压缩比都按实际写出字节计（原先按 zip 头
/// 声明的 size 累加、`io::copy` 不限长）。失败时 `destination` 被删除。
pub(super) fn extract(bytes: &[u8], destination: &Path) -> Result<(), InstallError> {
    archive_extract::extract_all(
        std::io::Cursor::new(bytes),
        bytes.len() as u64,
        destination,
        &PACKAGE_EXTRACT_LIMITS,
    )
    .map_err(map_extract_error)
}

/// 超限一律复用 `PLUGIN_PACKAGE_TOO_LARGE`，包体不合规复用 `PLUGIN_PACKAGE_UNREADABLE`。
fn map_extract_error(error: ArchiveExtractError) -> InstallError {
    match error {
        ArchiveExtractError::ArchiveTooLarge
        | ArchiveExtractError::TooManyEntries
        | ArchiveExtractError::FileTooLarge
        | ArchiveExtractError::ExpandedTooLarge
        | ArchiveExtractError::CompressionRatioTooHigh => InstallError::PackageTooLarge,
        ArchiveExtractError::InvalidArchive
        | ArchiveExtractError::UnsafePath
        | ArchiveExtractError::SymlinkRejected => InstallError::InvalidPackage,
        ArchiveExtractError::Io(error) => InstallError::Io(error),
    }
}

#[cfg(test)]
mod registry_tx_more_tests;
#[cfg(test)]
mod registry_tx_tests;
