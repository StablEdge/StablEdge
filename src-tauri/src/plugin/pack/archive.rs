use sha2::{Digest, Sha256};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;

use super::{PackError, ZIP_UNIX_FILE_MODE};
use crate::plugin::{installer, layout, manifest::PluginManifest};

const AGENT_SKILL_INVALID: &str = "agent skill is invalid: payload/agent/ must contain only the \
    declared entrypoint (<= 64 KiB) whose frontmatter has `name: plugin.<plugin_id>` and \
    `allowed-tools` limited to plugin_workspace / plugin_worker";

pub(super) fn create(
    manifest_json: &[u8],
    payload: &std::collections::BTreeMap<String, Vec<u8>>,
) -> Result<Vec<u8>, PackError> {
    let cursor = Cursor::new(Vec::new());
    let mut writer = zip::ZipWriter::new(cursor);
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(super::ZIP_COMPRESSION_LEVEL))
        .last_modified_time(zip::DateTime::default())
        .unix_permissions(ZIP_UNIX_FILE_MODE);

    writer
        .start_file(layout::MANIFEST_FILE, options)
        .map_err(PackError::Zip)?;
    writer.write_all(manifest_json).map_err(PackError::Io)?;
    for (path, bytes) in payload {
        writer.start_file(path, options).map_err(PackError::Zip)?;
        writer.write_all(bytes).map_err(PackError::Io)?;
    }
    writer
        .finish()
        .map_err(PackError::Zip)
        .map(Cursor::into_inner)
}

pub(super) fn verify(
    bytes: &[u8],
    expected: &PluginManifest,
    key: &ed25519_dalek::VerifyingKey,
) -> Result<(), PackError> {
    let manifest = installer::manifest_from_zip(bytes).map_err(|error| match error {
        installer::InstallError::Skill(crate::plugin::skill::PluginSkillError::Invalid) => {
            PackError::InvalidSource(AGENT_SKILL_INVALID)
        }
        other => PackError::Readback(other),
    })?;
    if manifest.plugin_id != expected.plugin_id
        || manifest.version != expected.version
        || manifest.files != expected.files
        || manifest.signature != expected.signature
        || manifest.publisher_key_id != expected.publisher_key_id
    {
        return Err(PackError::ReadbackMismatch);
    }
    manifest
        .verify_signature(key)
        .map_err(PackError::Manifest)?;

    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(PackError::Zip)?;
    for (path, expected_hash) in &manifest.files {
        let mut file = archive.by_name(path).map_err(PackError::Zip)?;
        let mut content = Vec::new();
        file.read_to_end(&mut content).map_err(PackError::Io)?;
        let actual = format!("{:x}", Sha256::digest(content));
        if !actual.eq_ignore_ascii_case(expected_hash) {
            return Err(PackError::ReadbackMismatch);
        }
    }
    Ok(())
}

pub(super) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), PackError> {
    let parent = path
        .parent()
        .ok_or(PackError::InvalidOutput("output has no parent"))?;
    std::fs::create_dir_all(parent).map_err(PackError::Io)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(PackError::Io)?;
    temporary.write_all(bytes).map_err(PackError::Io)?;
    temporary.as_file_mut().sync_all().map_err(PackError::Io)?;
    if std::fs::read(temporary.path()).map_err(PackError::Io)? != bytes {
        return Err(PackError::ReadbackMismatch);
    }
    let temporary_path = temporary.into_temp_path();
    replace(temporary_path.as_ref(), path)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn replace(source: &Path, destination: &Path) -> Result<(), PackError> {
    std::fs::rename(source, destination).map_err(PackError::Io)
}

#[cfg(target_os = "windows")]
fn replace(source: &Path, destination: &Path) -> Result<(), PackError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let destination = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(PackError::Io(std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}
