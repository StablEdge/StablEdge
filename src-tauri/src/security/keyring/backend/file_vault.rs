//! 文件凭据库的布局与读写（不含权限，权限在 `file_perms` 一层，换平台只换那一层）。
//!
//! - 位置：`<凭据目录>/<服务名转义>/<条目名的 SHA-256 十六进制>.json`，一个条目一个文件，
//!   所以退出登录删会话条目就是删掉那一个文件。服务名里 ASCII 字母、数字、`-`、`_` 原样保留，
//!   其余字节（包括 `.`、`/`、`\`）一律写成 `%XX`，拼不出路径分隔符和 `.`、`..`；条目名
//!   只以哈希出现在文件名里。
//! - 内容：`{"version":1,"service":"…","key":"…","secret":"<凭据原始字节的 base64>"}`。
//!   base64 只是为了在 JSON 里装任意字节，**不是加密**；拿到文件就等于拿到凭据。
//! - 写入：同目录下先写临时文件（`.` 开头、0600、`create_new`）并落盘，再改名替换，进程
//!   中途退出不会留下半个文件。已有条目文件先过和读一样的核对，不对就拒写；写或删一个条目时
//!   清掉它的残留临时文件。删掉最后一个条目时顺手删空的服务目录和凭据目录。
//! - 日志与报错只带路径和原因，不带凭据、不带文件内容（JSON 解析错误只报位置）。
//! - 并发：本进程内所有读写排在一把锁上；跨进程只有宿主一个写入方。

use std::fmt::Write as _;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::file_atomic::{remove_stale_temps, write_atomically};
use super::file_perms;

/// 条目文件的扩展名。
pub(crate) const ENTRY_EXTENSION: &str = "json";
/// 条目文件格式版本；读到别的版本拒绝读。
pub(crate) const VAULT_VERSION: u32 = 1;
/// 转义后的服务名最长这么多字节（目录名上限 255）。
pub(crate) const MAX_STEM_BYTES: usize = 200;
/// 服务名转义的前缀字符。
const ESCAPE_MARK: char = '%';

static VAULT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct EntryFile {
    version: u32,
    service: String,
    key: String,
    secret: String,
}

/// 从文件里读出的一个条目。不实现 `Debug`，免得凭据被顺手打进日志。
struct StoredEntry {
    service: String,
    key: String,
    secret: Vec<u8>,
}

fn lock() -> MutexGuard<'static, ()> {
    VAULT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn io_error(error: std::io::Error) -> keyring::Error {
    match error.kind() {
        ErrorKind::PermissionDenied => keyring::Error::NoStorageAccess(Box::new(error)),
        _ => keyring::Error::PlatformFailure(Box::new(error)),
    }
}

fn failure(path: &Path, detail: &str) -> keyring::Error {
    keyring::Error::PlatformFailure(format!("credential file {}: {detail}", path.display()).into())
}

/// 服务名转成目录名：只留 `[A-Za-z0-9_-]`，其余字节写成 `%XX`（大写十六进制）。
pub(crate) fn escape_service(service: &str) -> String {
    let mut stem = String::with_capacity(service.len());
    for byte in service.bytes() {
        if byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_' {
            stem.push(char::from(byte));
        } else {
            let _ = write!(stem, "{ESCAPE_MARK}{byte:02X}");
        }
    }
    stem
}

/// 条目名对应的文件名：SHA-256 的小写十六进制加扩展名。
pub(crate) fn entry_file_name(key: &str) -> String {
    let mut name = String::with_capacity(64 + 1 + ENTRY_EXTENSION.len());
    for byte in Sha256::digest(key.as_bytes()) {
        let _ = write!(name, "{byte:02x}");
    }
    name.push('.');
    name.push_str(ENTRY_EXTENSION);
    name
}

/// 一个 keyring 服务名对应的目录。
#[derive(Debug, Clone)]
pub(crate) struct Vault {
    root: PathBuf,
    dir: PathBuf,
    service: String,
}

impl Vault {
    /// 服务名为空或转义后太长时拒绝，不落任何文件。
    pub(crate) fn open(root: &Path, service: &str) -> keyring::Result<Self> {
        if service.is_empty() {
            return Err(keyring::Error::Invalid("service".into(), "empty".into()));
        }
        let stem = escape_service(service);
        if stem.len() > MAX_STEM_BYTES {
            let limit = u32::try_from(MAX_STEM_BYTES).unwrap_or(u32::MAX);
            return Err(keyring::Error::TooLong("service".into(), limit));
        }
        Ok(Self {
            root: root.to_path_buf(),
            dir: root.join(stem),
            service: service.to_owned(),
        })
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }

    pub(crate) fn entry_path(&self, key: &str) -> PathBuf {
        self.dir.join(entry_file_name(key))
    }

    pub(crate) fn get(&self, key: &str) -> keyring::Result<Vec<u8>> {
        let _guard = lock();
        for dir in [&self.root, &self.dir] {
            match file_perms::verify_dir(dir) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    return Err(keyring::Error::NoEntry)
                }
                Err(error) => return Err(io_error(error)),
            }
        }
        let path = self.entry_path(key);
        let stored = read_entry(&path)?.ok_or(keyring::Error::NoEntry)?;
        if stored.service != self.service || stored.key != key {
            return Err(failure(&path, "belongs to another entry"));
        }
        Ok(stored.secret)
    }

    pub(crate) fn set(&self, key: &str, secret: &[u8]) -> keyring::Result<()> {
        let _guard = lock();
        file_perms::ensure_private_dir(&self.root).map_err(io_error)?;
        file_perms::ensure_private_dir(&self.dir).map_err(io_error)?;
        // 已有的条目文件也先过核对：属主、权限不对或是符号链接就拒绝，不悄悄换掉（两平台同一套，
        // 核对规则在各自的 `file_perms`）。
        let path = self.entry_path(key);
        match file_perms::open_for_read(&path) {
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(io_error(error)),
        }
        remove_stale_temps(&self.dir, &entry_file_name(key));
        let body = serde_json::to_vec(&EntryFile {
            version: VAULT_VERSION,
            service: self.service.clone(),
            key: key.to_owned(),
            secret: base64::engine::general_purpose::STANDARD.encode(secret),
        })
        .map_err(|_| failure(&self.dir, "could not serialize the entry"))?;
        write_atomically(&path, &body).map_err(io_error)
    }

    /// 条目不存在报 `NoEntry`（与系统钥匙串一致）；先清它的残留临时文件，删完顺手删空目录。
    pub(crate) fn delete(&self, key: &str) -> keyring::Result<()> {
        let _guard = lock();
        remove_stale_temps(&self.dir, &entry_file_name(key));
        match fs::remove_file(self.entry_path(key)) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Err(keyring::Error::NoEntry)
            }
            Err(error) => return Err(io_error(error)),
        }
        remove_dir_if_empty(&self.dir);
        remove_dir_if_empty(&self.root);
        Ok(())
    }
}

/// 读一个条目文件：先过权限核对，再解析；没有这个文件是 `None`，内容坏了或版本不认识报错。
fn read_entry(path: &Path) -> keyring::Result<Option<StoredEntry>> {
    let mut raw = Vec::new();
    match file_perms::open_for_read(path).and_then(|mut file| file.read_to_end(&mut raw)) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
    }
    let parsed: EntryFile = serde_json::from_slice(&raw).map_err(|error| {
        let at = format!(
            "unreadable at line {} column {}",
            error.line(),
            error.column()
        );
        failure(path, &at)
    })?;
    if parsed.version != VAULT_VERSION {
        let detail = format!("version {} is not supported", parsed.version);
        return Err(failure(path, &detail));
    }
    let secret = base64::engine::general_purpose::STANDARD
        .decode(parsed.secret)
        .map_err(|_| failure(path, "secret is not base64"))?;
    Ok(Some(StoredEntry {
        service: parsed.service,
        key: parsed.key,
        secret,
    }))
}

/// 卸载清理：删掉整个凭据目录（含全部服务子目录和临时文件）。目录不存在不算错。
/// 只有 Windows 用（`--purge-credentials`）；Linux 卸载不删凭据。
#[cfg(windows)]
pub(crate) fn remove_all(root: &Path) -> std::io::Result<()> {
    let _guard = lock();
    match fs::remove_dir_all(root) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// 只删空目录（`remove_dir` 遇到不空会失败）；不空、不存在都不算错。
fn remove_dir_if_empty(dir: &Path) {
    let _ = fs::remove_dir(dir);
}
