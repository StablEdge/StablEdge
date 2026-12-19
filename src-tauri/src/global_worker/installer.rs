use std::collections::HashSet;
use std::path::Path;

use ed25519_dalek::VerifyingKey;
use rusqlite::params;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::storage::db::user_schema::open_user_db;

use super::extract::{extract, EXTRACT_LIMITS};
use super::manifest::GlobalWorkerManifest;
use crate::security::archive_extract;

const MANIFEST_FILE: &str = "worker.json";
pub(super) const MAX_PACKAGE_BYTES: usize = 512 * 1024 * 1024;
pub(super) const MAX_FILE_COUNT: usize = 4_096;
pub(super) const MAX_EXPANDED_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

pub fn preview(bytes: &[u8]) -> Result<GlobalWorkerManifest, String> {
    if bytes.len() > MAX_PACKAGE_BYTES {
        return Err("GLOBAL_WORKER_PACKAGE_TOO_LARGE".to_owned());
    }
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| "invalid zip")?;
    let raw = {
        let mut file = archive
            .by_name(MANIFEST_FILE)
            .map_err(|_| "missing worker.json")?;
        archive_extract::read_entry_limited(
            &mut file,
            bytes.len() as u64,
            MAX_MANIFEST_BYTES,
            EXTRACT_LIMITS.max_compression_ratio,
        )
        .map_err(|_| "GLOBAL_WORKER_INVALID_MANIFEST".to_owned())?
    };
    let manifest = GlobalWorkerManifest::parse(&raw)?;
    validate_archive(&mut archive, &manifest)?;
    Ok(manifest)
}

pub fn install(
    user_root: &Path,
    worker_root: &Path,
    bytes: &[u8],
    trusted_key: Option<&VerifyingKey>,
    allow_unsigned: bool,
) -> Result<GlobalWorkerManifest, String> {
    let manifest = preview(bytes)?;
    match trusted_key {
        Some(key) => {
            let key_id = format!("{:x}", Sha256::digest(key.to_bytes()));
            if manifest.publisher_key_id != key_id {
                return Err("GLOBAL_WORKER_PUBLISHER_KEY_MISMATCH".to_owned());
            }
            manifest.verify_signature(key)?;
        }
        None if allow_unsigned => {}
        None => return Err("GLOBAL_WORKER_SIGNATURE_REQUIRED".to_owned()),
    }

    std::fs::create_dir_all(worker_root).map_err(|error| error.to_string())?;
    let staging = worker_root.join(format!(".staging-{}", Uuid::new_v4()));
    let destination = worker_root
        .join(&manifest.service_id)
        .join(&manifest.version);
    let backup = worker_root.join(format!(".backup-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
    if let Err(error) = extract(bytes, &staging) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    verify_files(&manifest, &staging)?;
    // Linux 上包目录是只读、可执行地绑进沙箱的，没有执行位的程序起不来：落盘前补上
    // （`security/worker_exec.rs`）。入口是不是按可执行文件启动，清单里写着。
    #[cfg(target_os = "linux")]
    {
        let declared: Vec<&str> = if super::manager::is_executable_runtime(&manifest.runtime) {
            vec![manifest.entrypoint.as_str()]
        } else {
            Vec::new()
        };
        if let Err(error) = crate::security::worker_exec::ensure_executable(&staging, &declared) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(error.to_string());
        }
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let had_previous = destination.exists();
    if had_previous {
        std::fs::rename(&destination, &backup).map_err(|error| error.to_string())?;
    }
    if let Err(error) = std::fs::rename(&staging, &destination) {
        if had_previous {
            let _ = std::fs::rename(&backup, &destination);
        }
        return Err(error.to_string());
    }
    if let Err(error) = register(user_root, &manifest, &destination) {
        let _ = std::fs::remove_dir_all(&destination);
        if had_previous {
            let _ = std::fs::rename(&backup, &destination);
        }
        return Err(error);
    }
    let _ = std::fs::remove_dir_all(&backup);
    Ok(manifest)
}

fn validate_archive(
    archive: &mut zip::ZipArchive<std::io::Cursor<&[u8]>>,
    manifest: &GlobalWorkerManifest,
) -> Result<(), String> {
    if archive.len() > MAX_FILE_COUNT + 1 {
        return Err("GLOBAL_WORKER_TOO_MANY_FILES".to_owned());
    }
    let expected: HashSet<_> = manifest
        .files
        .keys()
        .map(|path| path.replace('\\', "/"))
        .chain(std::iter::once(MANIFEST_FILE.to_owned()))
        .collect();
    let mut seen = HashSet::new();
    let mut total = 0_u64;
    for index in 0..archive.len() {
        let file = archive.by_index(index).map_err(|_| "invalid zip entry")?;
        let path = file
            .enclosed_name()
            .ok_or_else(|| "unsafe zip entry".to_owned())?
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_owned();
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
            || (!file.is_dir() && (!expected.contains(&path) || !seen.insert(path)))
        {
            return Err("GLOBAL_WORKER_CLOSED_FILE_SET_VIOLATION".to_owned());
        }
        total = total.saturating_add(file.size());
        if total > MAX_EXPANDED_BYTES {
            return Err("GLOBAL_WORKER_EXPANDED_TOO_LARGE".to_owned());
        }
    }
    if seen != expected {
        return Err("GLOBAL_WORKER_CLOSED_FILE_SET_VIOLATION".to_owned());
    }
    Ok(())
}

fn verify_files(manifest: &GlobalWorkerManifest, root: &Path) -> Result<(), String> {
    for (relative, expected) in &manifest.files {
        let bytes = std::fs::read(root.join(relative)).map_err(|_| relative.clone())?;
        let actual = format!("{:x}", Sha256::digest(bytes));
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(format!("GLOBAL_WORKER_HASH_MISMATCH:{relative}"));
        }
    }
    Ok(())
}

fn register(
    user_root: &Path,
    manifest: &GlobalWorkerManifest,
    package_path: &Path,
) -> Result<(), String> {
    let mut conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let tx = conn.transaction().map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "INSERT INTO global_worker_service (
            service_id, version, api_major, status, package_path, manifest_json,
            publisher_key_id, installed_at, updated_at
         ) VALUES (?1, ?2, ?3, 'installed_disabled', ?4, ?5, ?6, ?7, ?7)
         ON CONFLICT(service_id, version) DO UPDATE SET
            api_major=excluded.api_major, status=excluded.status,
            package_path=excluded.package_path, manifest_json=excluded.manifest_json,
            publisher_key_id=excluded.publisher_key_id, updated_at=excluded.updated_at",
        params![
            manifest.service_id,
            manifest.version,
            manifest.api_major()?,
            path_text(package_path),
            serde_json::to_string(manifest).map_err(|error| error.to_string())?,
            manifest.publisher_key_id,
            now,
        ],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

/// 装完的全局 Worker 包目录里执行位对不对（走真安装路径）。只在 Linux 上编。
#[cfg(all(test, target_os = "linux"))]
#[path = "installer_exec_bit_tests.rs"]
mod exec_bit_tests;
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn preview_rejects_unlisted_archive_entries() {
        let worker = b"print('worker')";
        let manifest = serde_json::json!({
            "schema_version": 1,
            "service_id": "example.ocr",
            "name": "OCR",
            "version": "1.0.0",
            "api_version": "1.0.0",
            "protocol_version": "2.0",
            "entrypoint": "worker.py",
            "runtime": "python",
            "singleton": false,
            "methods": ["ocr.extract"],
            "permissions": [],
            "resource_limits": {
                "memory_mb": 128,
                "cpu_percent": 25,
                "max_concurrency": 1
            },
            "platforms": ["windows-x86_64"],
            "files": {
                "worker.py": format!("{:x}", Sha256::digest(worker))
            },
            "publisher": "Example",
            "publisher_key_id": "example-key",
            "signature": ""
        });
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = SimpleFileOptions::default();
            writer.start_file(MANIFEST_FILE, options).unwrap();
            writer.write_all(manifest.to_string().as_bytes()).unwrap();
            writer.start_file("worker.py", options).unwrap();
            writer.write_all(worker).unwrap();
            writer.start_file("undeclared.txt", options).unwrap();
            writer.write_all(b"unexpected").unwrap();
            writer.finish().unwrap();
        }
        assert!(preview(&cursor.into_inner()).is_err());
    }

    #[test]
    fn packaged_global_ocr_manifest_hashes_and_signature_verify() {
        let root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/examples/global-ocr-worker");
        let raw = std::fs::read(root.join(MANIFEST_FILE)).unwrap();
        let manifest = GlobalWorkerManifest::parse(&raw).unwrap();
        verify_files(&manifest, &root).unwrap();
        manifest
            .verify_signature(&crate::plugin::installer::official_publisher_key())
            .unwrap();
    }
}
