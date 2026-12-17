//! 放入包裹前核对要复制的包内文件：在签名 `files` 里、文件还在、大小不超限、sha256 与清单一致。
//! 全部通过才开始复制（复制本身在命令层走 `chat_attachment_copy_local` 同一套实现）。

use std::io::Read;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::commands::error::SerializableError;
use crate::plugin::codes::{PLUGIN_CHAT_CHIP_RESOURCE_INVALID, PLUGIN_CHAT_CHIP_TOO_LARGE};
use crate::plugin::layout;
use crate::plugin::manifest::{
    valid_chat_chip_resource_path, CHAT_CHIP_FILES_TOTAL_MAX_BYTES, CHAT_CHIP_FILE_MAX_BYTES,
};
use crate::plugin::registry::PluginRecord;

const HASH_BUFFER_BYTES: usize = 64 * 1024;

/// 一个已核对的包内文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedChipFile {
    /// 清单里的相对路径（`payload/...`）。
    pub relative: String,
    /// 已安装包里的绝对路径。
    pub source: PathBuf,
    /// 文件名（不含目录），作为附件的原始名。
    pub name: String,
    pub size: u64,
}

fn resource_invalid(path: &str, reason: &str) -> SerializableError {
    SerializableError::new(
        PLUGIN_CHAT_CHIP_RESOURCE_INVALID,
        format!("{path}: {reason}"),
    )
}

fn too_large(path: &str, limit: u64) -> SerializableError {
    SerializableError::new(
        PLUGIN_CHAT_CHIP_TOO_LARGE,
        format!("{path}: exceeds {limit} bytes"),
    )
}

fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_BUFFER_BYTES];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn verify_one(
    record: &PluginRecord,
    package: &Path,
    relative: &str,
) -> Result<VerifiedChipFile, SerializableError> {
    let files = &record.manifest.files;
    let expected = files
        .get(relative)
        .filter(|_| valid_chat_chip_resource_path(relative, files))
        .ok_or_else(|| resource_invalid(relative, "must be a payload/ path listed in files"))?;
    let source = package.join(relative);
    let metadata = std::fs::metadata(&source)
        .ok()
        .filter(std::fs::Metadata::is_file)
        .ok_or_else(|| resource_invalid(relative, "file missing"))?;
    if metadata.len() > CHAT_CHIP_FILE_MAX_BYTES {
        return Err(too_large(relative, CHAT_CHIP_FILE_MAX_BYTES));
    }
    let actual = sha256_file(&source).map_err(|_| resource_invalid(relative, "unreadable"))?;
    if !actual.eq_ignore_ascii_case(expected) {
        return Err(resource_invalid(relative, "hash mismatch"));
    }
    let name = relative.rsplit('/').next().unwrap_or(relative).to_owned();
    Ok(VerifiedChipFile {
        relative: relative.to_owned(),
        source,
        name,
        size: metadata.len(),
    })
}

/// 依次核对 `files`；任何一个不过就整体拒绝，一个文件都不复制。
pub fn verify_chip_files(
    record: &PluginRecord,
    plugin_root: &Path,
    files: &[String],
) -> Result<Vec<VerifiedChipFile>, SerializableError> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let package = layout::package_version_dir(plugin_root, &record.plugin_id, &record.version)
        .map_err(|reason| resource_invalid(&record.plugin_id, reason))?;
    let mut total = 0u64;
    let mut verified = Vec::with_capacity(files.len());
    for relative in files {
        let file = verify_one(record, &package, relative)?;
        total = total.saturating_add(file.size);
        if total > CHAT_CHIP_FILES_TOTAL_MAX_BYTES {
            return Err(too_large("files", CHAT_CHIP_FILES_TOTAL_MAX_BYTES));
        }
        verified.push(file);
    }
    Ok(verified)
}
