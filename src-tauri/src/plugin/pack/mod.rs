//! Deterministic, closed-set plugin package builder.

mod archive;
mod scan;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

use super::manifest::{ManifestError, PluginManifest};

const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const ZIP_COMPRESSION_LEVEL: i64 = 9;
const ZIP_UNIX_FILE_MODE: u32 = 0o100644;

#[derive(Debug, thiserror::Error)]
pub enum PackError {
    #[error("plugin source is invalid: {0}")]
    InvalidSource(&'static str),
    #[error("plugin output is invalid: {0}")]
    InvalidOutput(&'static str),
    #[error("symbolic links are forbidden: {0}")]
    Symlink(PathBuf),
    #[error("source path escapes the plugin root: {0}")]
    EscapedPath(PathBuf),
    #[error("plugin payload exceeds the package size limit")]
    PackageTooLarge,
    #[error("only schema v3 packages are supported")]
    UnsupportedSchema,
    #[error("{0}")]
    Manifest(#[from] ManifestError),
    #[error("plugin package IO failed")]
    Io(#[source] std::io::Error),
    #[error("plugin ZIP creation failed")]
    Zip(#[source] zip::result::ZipError),
    #[error("plugin package readback failed")]
    Readback(#[source] super::installer::InstallError),
    #[error("plugin package readback differs from the built manifest")]
    ReadbackMismatch,
}

impl PackError {
    /// 协议错误码（`plugin/protocol/v1/registry.json`）。命令层与 Security
    /// Gateway 共用同一映射，避免两个入口各写一套口径。
    pub fn protocol_code(&self) -> &'static str {
        match self {
            PackError::PackageTooLarge => crate::plugin::codes::PLUGIN_PACKAGE_TOO_LARGE,
            PackError::Manifest(_) => crate::plugin::codes::PLUGIN_MANIFEST_INVALID,
            PackError::InvalidSource(_)
            | PackError::InvalidOutput(_)
            | PackError::Symlink(_)
            | PackError::EscapedPath(_)
            | PackError::UnsupportedSchema => crate::plugin::codes::PLUGIN_PACKAGE_UNREADABLE,
            PackError::Io(_)
            | PackError::Zip(_)
            | PackError::Readback(_)
            | PackError::ReadbackMismatch => crate::plugin::codes::PLUGIN_PACK_FAILED,
        }
    }

    /// 是否属于调用方可修正的输入问题（源码 / 清单 / 体积），而非宿主内部
    /// 故障。Gateway 据此选 400 / 500。
    pub fn is_caller_error(&self) -> bool {
        !matches!(
            self,
            PackError::Io(_)
                | PackError::Zip(_)
                | PackError::Readback(_)
                | PackError::ReadbackMismatch
        )
    }
}

#[derive(Debug)]
pub struct PackArtifact {
    pub bytes: Vec<u8>,
    pub manifest: PluginManifest,
    pub sha256: String,
}

#[derive(Debug, Default)]
pub struct PluginPackService;

impl PluginPackService {
    /// Builds and verifies a package without touching the output path.
    pub fn build(
        &self,
        source: &Path,
        signing_key: &SigningKey,
    ) -> Result<PackArtifact, PackError> {
        let (mut manifest, payload) = prepare(source)?;
        // 签名包（创作 / 发布）强制带规格图标；不签名的内置包与已发布的旧包不受此限。
        super::icon_validate::require_pack_icon(&manifest, &payload)?;
        super::starter::package::require_pack_starter_images(&manifest, &payload)?;
        super::chat_chip::package::require_pack_chat_chip_resources(&manifest, &payload)?;
        let verifying_key = signing_key.verifying_key();
        manifest.publisher_key_id = Some(format!("{:x}", Sha256::digest(verifying_key.as_bytes())));
        manifest.signature = Some(String::new());
        manifest.validate()?;
        let signing_payload = canonical_v3_signing_payload(&manifest)?;
        manifest.signature = Some(STANDARD.encode(signing_key.sign(&signing_payload).to_bytes()));
        manifest.validate()?;

        let mut manifest_json =
            serde_json::to_vec_pretty(&manifest).map_err(ManifestError::InvalidJson)?;
        manifest_json.push(b'\n');
        let bytes = archive::create(&manifest_json, &payload)?;
        archive::verify(&bytes, &manifest, &verifying_key)?;
        let sha256 = format!("{:x}", Sha256::digest(&bytes));
        Ok(PackArtifact {
            bytes,
            manifest,
            sha256,
        })
    }

    /// 不签名的包，供安装包随附的内置插件使用。
    pub fn build_unsigned(&self, source: &Path) -> Result<Vec<u8>, PackError> {
        let (mut manifest, payload) = prepare(source)?;
        manifest.publisher_key_id = None;
        manifest.signature = None;
        manifest.validate()?;
        let mut manifest_json =
            serde_json::to_vec_pretty(&manifest).map_err(ManifestError::InvalidJson)?;
        manifest_json.push(b'\n');
        archive::create(&manifest_json, &payload)
    }

    /// Builds, verifies, then atomically replaces the requested output.
    pub fn pack(
        &self,
        source: &Path,
        output: &Path,
        signing_key: &SigningKey,
    ) -> Result<PackArtifact, PackError> {
        let artifact = self.build(source, signing_key)?;
        archive::atomic_write(output, &artifact.bytes)?;
        Ok(artifact)
    }
}

fn prepare(
    source: &Path,
) -> Result<(PluginManifest, std::collections::BTreeMap<String, Vec<u8>>), PackError> {
    let scanned = scan::scan(source)?;
    let mut manifest: PluginManifest =
        serde_json::from_slice(&scanned.manifest_bytes).map_err(ManifestError::InvalidJson)?;
    if manifest.schema_version != 3 {
        return Err(PackError::UnsupportedSchema);
    }
    // `files` 是打包产物字段而不是源码输入白名单：桌面端创作时允许它为空
    // 或过期，Host 以实际 payload 快照重建封闭集合。进包内容只有
    // `plugin.json` + `payload/`（其余顶层条目被扫描阶段忽略，见
    // `scan.rs`），且扫描阶段拒绝符号链接与路径逃逸。
    manifest.files = scan::hashes(&scanned.payload);
    super::i18n_validate::validate_ui_catalogs(&manifest, &scanned.payload)?;
    Ok((manifest, scanned.payload))
}

/// Produces the v3 domain-separated JCS bytes consumed by Ed25519.
pub fn canonical_v3_signing_payload(manifest: &PluginManifest) -> Result<Vec<u8>, PackError> {
    if manifest.schema_version != 3 {
        return Err(PackError::UnsupportedSchema);
    }
    manifest.signing_payload().map_err(PackError::Manifest)
}

#[cfg(test)]
mod tests;
