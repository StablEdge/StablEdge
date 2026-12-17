//! 断开继承的残留标记（仅 Windows），供 `windows_acl_detach` 用。
//!
//! 每个由我们断开继承的受保护目录，在数据根下的 `sandbox-detach/` 里留一份记录：断开之前写好、
//! 恢复成功之后才删。数据根本身是应用数据类受保护目录，脚本读不到也写不进，记录没法被伪造。
//! 记录里只有目录路径和复制出来的那几条显式 ACE 的原始字节（十六进制），不含任何令牌或凭据。
//! 文件名取目录路径（小写）的 SHA-256，同一目录只有一份。
//!
//! v2 起（快路径）另记 P 断开前的整份 DACL（控制位、修订号、逐条 ACE 原始字节，等价于只含 DACL 的
//! 自相对安全描述符）和父目录指纹；两项都在、指纹没变时只把 P 这一层原样写回。v1 记录照常读，
//! 按整树恢复处理。

use super::windows_acl_image::DaclImage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

/// 记录格式版本；写新版，读新旧两版，别的版本当作坏记录跳过。
const RECORD_VERSION: u32 = 2;
const LEGACY_RECORD_VERSION: u32 = 1;
const RECORD_EXTENSION: &str = "json";
/// 先写临时文件再改名，改名是原子的，不会留下写了一半的记录。
const TEMP_EXTENSION: &str = "json.tmp";
/// 十六进制编码每个字节占两位。
const HEX_DIGITS_PER_BYTE: usize = 2;
const HEX_RADIX: u32 = 16;

#[derive(Serialize, Deserialize)]
struct Record {
    version: u32,
    path: PathBuf,
    copies: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    original: Option<StoredImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_fingerprint: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct StoredImage {
    control: u16,
    revision: u8,
    aces: Vec<String>,
}

/// 一条残留标记的内容。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct Entry {
    /// 断开时复制出来的显式 ACE。
    pub copies: Vec<Vec<u8>>,
    /// 断开前 P 的整份 DACL（v1 记录没有）。
    pub original: Option<DaclImage>,
    /// 断开时父目录的指纹（`windows_acl_image::fingerprint`）。
    pub parent_fingerprint: Option<String>,
}

#[cfg(test)]
impl Entry {
    /// v1 记录读出来的样子（只有复制件）；`read_record` 直接构造，这里只给用例比对用。
    pub(super) fn legacy(copies: Vec<Vec<u8>>) -> Self {
        Self {
            copies,
            ..Self::default()
        }
    }
}

/// 残留标记所在的目录。
#[derive(Debug, Clone)]
pub(super) struct Journal {
    dir: PathBuf,
}

impl Journal {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub(super) fn file_for(&self, path: &Path) -> PathBuf {
        let key = path.to_string_lossy().to_lowercase();
        let digest = Sha256::digest(key.as_bytes());
        self.dir
            .join(format!("{}.{RECORD_EXTENSION}", to_hex(digest.as_slice())))
    }

    /// 写入（或覆盖）`path` 的记录，落盘后才返回。
    pub(super) fn store(&self, path: &Path, entry: &Entry) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let record = Record {
            version: RECORD_VERSION,
            path: path.to_path_buf(),
            copies: entry.copies.iter().map(|copy| to_hex(copy)).collect(),
            original: entry.original.as_ref().map(|image| StoredImage {
                control: image.control,
                revision: image.revision,
                aces: image.aces.iter().map(|ace| to_hex(ace)).collect(),
            }),
            parent_fingerprint: entry.parent_fingerprint.clone(),
        };
        let bytes = serde_json::to_vec(&record).map_err(std::io::Error::other)?;
        let file = self.file_for(path);
        let temp = file.with_extension(TEMP_EXTENSION);
        {
            let mut handle = std::fs::File::create(&temp)?;
            handle.write_all(&bytes)?;
            handle.sync_all()?;
        }
        std::fs::rename(&temp, &file)
    }

    /// `path` 的记录；没有记录或记录坏了返回 `None`。
    pub(super) fn load(&self, path: &Path) -> Option<Entry> {
        let (recorded, entry) = read_record(&self.file_for(path))?;
        same_path(&recorded, path).then_some(entry)
    }

    /// 删掉 `path` 的记录；本来就没有也算成功。
    pub(super) fn remove(&self, path: &Path) -> std::io::Result<()> {
        match std::fs::remove_file(self.file_for(path)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// 目录里全部可读的记录；坏记录跳过并记日志。
    pub(super) fn entries(&self) -> Vec<(PathBuf, Entry)> {
        let Ok(listing) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut entries = Vec::new();
        for file in listing.flatten().map(|entry| entry.path()) {
            if file.extension().and_then(|ext| ext.to_str()) != Some(RECORD_EXTENSION) {
                continue;
            }
            match read_record(&file) {
                Some(entry) => entries.push(entry),
                None => tracing::warn!("unreadable sandbox detach marker skipped"),
            }
        }
        entries
    }
}

fn read_record(file: &Path) -> Option<(PathBuf, Entry)> {
    let bytes = std::fs::read(file).ok()?;
    let record: Record = serde_json::from_slice(&bytes).ok()?;
    if record.version != RECORD_VERSION && record.version != LEGACY_RECORD_VERSION {
        return None;
    }
    let original = match record.original {
        Some(stored) => Some(DaclImage {
            control: stored.control,
            revision: stored.revision,
            aces: decode_all(&stored.aces)?,
        }),
        None => None,
    };
    let entry = Entry {
        copies: decode_all(&record.copies)?,
        original,
        parent_fingerprint: record.parent_fingerprint,
    };
    Some((record.path, entry))
}

fn decode_all(texts: &[String]) -> Option<Vec<Vec<u8>>> {
    texts.iter().map(|text| from_hex(text)).collect()
}

fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(HEX_DIGITS_PER_BYTE) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(HEX_DIGITS_PER_BYTE)
        .map(|start| u8::from_str_radix(&text[start..start + HEX_DIGITS_PER_BYTE], HEX_RADIX).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACE: [u8; 4] = [0x00, 0x03, 0x14, 0x00];

    #[test]
    fn v2_round_trips_the_original_dacl_and_parent_fingerprint() {
        let tmp = tempfile::tempdir().unwrap();
        let journal = Journal::new(tmp.path().to_path_buf());
        let path = Path::new(r"C:\ws\AppData");
        let entry = Entry {
            copies: vec![ACE.to_vec()],
            original: Some(DaclImage {
                control: 0x8404,
                revision: 2,
                aces: vec![ACE.to_vec(), vec![0xAB; 8]],
            }),
            parent_fingerprint: Some("f00d".into()),
        };
        journal.store(path, &entry).unwrap();
        assert_eq!(journal.load(path), Some(entry.clone()));
        assert_eq!(journal.load(Path::new(r"c:\WS\appdata")), Some(entry));
    }

    #[test]
    fn v1_records_still_load_as_legacy_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let journal = Journal::new(tmp.path().to_path_buf());
        let path = Path::new(r"C:\ws\AppData");
        let v1 = serde_json::json!({
            "version": LEGACY_RECORD_VERSION,
            "path": path,
            "copies": [to_hex(&ACE)],
        });
        std::fs::write(journal.file_for(path), v1.to_string()).unwrap();
        assert_eq!(journal.load(path), Some(Entry::legacy(vec![ACE.to_vec()])));
        let unknown = serde_json::json!({ "version": 99, "path": path, "copies": [] });
        std::fs::write(journal.file_for(path), unknown.to_string()).unwrap();
        assert_eq!(journal.load(path), None);
    }
}
