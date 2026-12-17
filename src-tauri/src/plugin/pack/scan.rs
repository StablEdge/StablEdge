use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Component, Path};

use super::{PackError, MAX_MANIFEST_BYTES};
use crate::plugin::{constants::MAX_PACKAGE_BYTES, layout};

pub(super) struct ScannedSource {
    pub manifest_bytes: Vec<u8>,
    pub payload: BTreeMap<String, Vec<u8>>,
}

pub(super) fn scan(source: &Path) -> Result<ScannedSource, PackError> {
    if !source.exists() {
        return Err(PackError::InvalidSource("source directory does not exist"));
    }
    reject_symlink(source)?;
    if !source.is_dir() {
        return Err(PackError::InvalidSource("source is not a directory"));
    }
    let canonical_root = source.canonicalize().map_err(PackError::Io)?;
    let mut manifest_bytes = None;
    let mut payload = BTreeMap::new();

    for entry in sorted_entries(source)? {
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or(PackError::InvalidSource("source path is not UTF-8"))?;
        match name {
            layout::MANIFEST_FILE => {
                reject_symlink(&entry.path())?;
                if !entry.file_type().map_err(PackError::Io)?.is_file() {
                    return Err(PackError::InvalidSource("plugin.json is not a file"));
                }
                manifest_bytes = Some(read_confined(&entry.path(), &canonical_root)?);
            }
            layout::PAYLOAD_DIR => {
                reject_symlink(&entry.path())?;
                if !entry.file_type().map_err(PackError::Io)?.is_dir() {
                    return Err(PackError::InvalidSource("payload is not a directory"));
                }
                scan_payload(&entry.path(), source, &canonical_root, &mut payload)?;
            }
            // 与官方 Node packer（scripts/package-plugin.mjs）同契约：源码树
            // 只取 `plugin.json` + `payload/`，README、tests、构建产物等其余
            // 顶层条目一律忽略、不进包。真实插件源码目录（含本仓库自带插件）
            // 普遍带有这些文件，拒绝会让合法源码无法打包。
            _ => continue,
        }
    }

    let manifest_bytes =
        manifest_bytes.ok_or(PackError::InvalidSource("plugin.json is missing"))?;
    if manifest_bytes.len() > MAX_MANIFEST_BYTES {
        return Err(PackError::InvalidSource("plugin.json is too large"));
    }
    Ok(ScannedSource {
        manifest_bytes,
        payload,
    })
}

pub(super) fn hashes(payload: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, String> {
    payload
        .iter()
        .map(|(path, bytes)| (path.clone(), format!("{:x}", Sha256::digest(bytes))))
        .collect()
}

fn scan_payload(
    directory: &Path,
    source: &Path,
    canonical_root: &Path,
    output: &mut BTreeMap<String, Vec<u8>>,
) -> Result<(), PackError> {
    for entry in sorted_entries(directory)? {
        let path = entry.path();
        reject_symlink(&path)?;
        let kind = entry.file_type().map_err(PackError::Io)?;
        if kind.is_dir() {
            scan_payload(&path, source, canonical_root, output)?;
        } else if kind.is_file() {
            let relative = path
                .strip_prefix(source)
                .map_err(|_| PackError::EscapedPath(path.clone()))?;
            if relative
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
            {
                return Err(PackError::EscapedPath(path));
            }
            let relative = relative
                .to_str()
                .ok_or(PackError::InvalidSource("payload path is not UTF-8"))?
                .replace('\\', "/");
            let bytes = read_confined(&entry.path(), canonical_root)?;
            let total = output
                .values()
                .try_fold(bytes.len() as u64, |sum, item| {
                    sum.checked_add(item.len() as u64)
                })
                .ok_or(PackError::PackageTooLarge)?;
            if total > MAX_PACKAGE_BYTES {
                return Err(PackError::PackageTooLarge);
            }
            output.insert(relative, bytes);
        } else {
            return Err(PackError::InvalidSource("unsupported filesystem entry"));
        }
    }
    Ok(())
}

fn sorted_entries(directory: &Path) -> Result<Vec<std::fs::DirEntry>, PackError> {
    let mut entries = std::fs::read_dir(directory)
        .map_err(PackError::Io)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(PackError::Io)?;
    entries.sort_by_key(|entry| entry.file_name());
    Ok(entries)
}

fn reject_symlink(path: &Path) -> Result<(), PackError> {
    let metadata = std::fs::symlink_metadata(path).map_err(PackError::Io)?;
    if metadata.file_type().is_symlink() {
        return Err(PackError::Symlink(path.to_path_buf()));
    }
    Ok(())
}

fn read_confined(path: &Path, root: &Path) -> Result<Vec<u8>, PackError> {
    let canonical = path.canonicalize().map_err(PackError::Io)?;
    if !canonical.starts_with(root) {
        return Err(PackError::EscapedPath(path.to_path_buf()));
    }
    let bytes = std::fs::read(&canonical).map_err(PackError::Io)?;
    reject_symlink(path)?;
    Ok(bytes)
}
