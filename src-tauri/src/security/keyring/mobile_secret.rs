//! 手机随行（`crate::mobile::vault`）的钥匙串条目：证书私钥、设备密钥与 APNs 密钥整份一条 JSON。
//!
//! Windows 凭据管理器单条上限 2560 字节（UTF-16，约 1280 字符），8 台设备 + APNs .p8 会超。
//! 所以超过阈值时**分片**存：主键只放一个小清单 `stabledge-shards:v1:<代>:<片数>`，分片键为
//! `<主键>#<代>.<序号>`（序号从 1 起）。每次分片写入换一代：先写新一代分片，再改清单（提交点），
//! 最后删上一代分片——中途崩溃时清单仍指向完整的旧代，不会读到半新半旧的拼接。
//!
//! macOS 不分片：未签名的内部构建每碰一个新钥匙串条目都可能弹一次授权框。分片逻辑本身全平台
//! 编译并单测，阈值可注入。旧版写下的单条 JSON（不以清单前缀开头）照常读出，下次写入时按新
//! 规则落盘。
use crate::security::error::SecurityError;

use super::ApiKeyStore;

/// 主键里的分片清单前缀；单条存储的值是 JSON（以 `{` 开头），不会与之混淆。
const SHARD_MANIFEST_PREFIX: &str = "stabledge-shards:v1:";
/// 清单里「代」与「片数」之间的分隔符。
const SHARD_MANIFEST_SEPARATOR: char = ':';
/// 主键与分片后缀之间的分隔符。
const SHARD_KEY_SEPARATOR: char = '#';
/// 分片后缀里「代」与「序号」之间的分隔符。
const SHARD_INDEX_SEPARATOR: char = '.';
/// 首次分片写入用的代号。
const FIRST_SHARD_GENERATION: u32 = 1;
/// Windows 每片的安全上限（UTF-16 码元）：低于凭据上限 1280，给目标名等元数据留余量。
const WINDOWS_SHARD_THRESHOLD_UTF16: usize = 1200;

/// 当前平台的分片阈值；`None` 表示不分片（macOS / Linux）。
const PLATFORM_SHARD_THRESHOLD: Option<usize> = if cfg!(target_os = "windows") {
    Some(WINDOWS_SHARD_THRESHOLD_UTF16)
} else {
    None
};

impl ApiKeyStore {
    pub fn read_mobile_companion(&self, key: &str) -> Result<Option<String>, SecurityError> {
        read_sharded(self, key)
    }

    pub fn write_mobile_companion(&self, key: &str, secret: &str) -> Result<(), SecurityError> {
        write_sharded(self, key, secret, PLATFORM_SHARD_THRESHOLD)
    }

    /// 通用分片读：给可能超过 Windows 单条上限的长值（如远程 MCP 的 OAuth 令牌集）用，
    /// 规则与手机随行条目相同。
    pub(crate) fn read_sharded_secret(&self, key: &str) -> Result<Option<String>, SecurityError> {
        read_sharded(self, key)
    }

    /// 通用分片写：先写新一代分片再改清单，最后删上一代。
    pub(crate) fn write_sharded_secret(
        &self,
        key: &str,
        secret: &str,
    ) -> Result<(), SecurityError> {
        write_sharded(self, key, secret, PLATFORM_SHARD_THRESHOLD)
    }

    /// 通用分片删：主键与当前一代分片一起删。
    pub(crate) fn delete_sharded_secret(&self, key: &str) -> Result<(), SecurityError> {
        delete_sharded(self, key)
    }
}

/// 分片读写所需的最小钥匙串操作；生产实现是 [`ApiKeyStore`]，测试用内存替身。
trait RawSecrets {
    fn get(&self, key: &str) -> Result<Option<String>, SecurityError>;
    fn set(&self, key: &str, value: &str) -> Result<(), SecurityError>;
    fn remove(&self, key: &str) -> Result<(), SecurityError>;
}

impl RawSecrets for ApiKeyStore {
    fn get(&self, key: &str) -> Result<Option<String>, SecurityError> {
        self.read_raw(key)
    }

    fn set(&self, key: &str, value: &str) -> Result<(), SecurityError> {
        self.write_raw(key, value)
    }

    fn remove(&self, key: &str) -> Result<(), SecurityError> {
        self.delete_raw(key)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Manifest {
    generation: u32,
    count: usize,
}

impl Manifest {
    fn parse(raw: &str) -> Option<Self> {
        let rest = raw.strip_prefix(SHARD_MANIFEST_PREFIX)?;
        let (generation, count) = rest.split_once(SHARD_MANIFEST_SEPARATOR)?;
        Some(Self {
            generation: generation.parse().ok()?,
            count: count.parse().ok()?,
        })
    }

    fn encode(self) -> String {
        format!(
            "{SHARD_MANIFEST_PREFIX}{}{SHARD_MANIFEST_SEPARATOR}{}",
            self.generation, self.count
        )
    }

    fn shard_key(self, key: &str, index: usize) -> String {
        format!(
            "{key}{SHARD_KEY_SEPARATOR}{}{SHARD_INDEX_SEPARATOR}{index}",
            self.generation
        )
    }
}

fn read_sharded(store: &impl RawSecrets, key: &str) -> Result<Option<String>, SecurityError> {
    let Some(head) = store.get(key)? else {
        return Ok(None);
    };
    let Some(manifest) = Manifest::parse(&head) else {
        // 旧格式：整份就在主键里。
        return Ok(Some(head));
    };
    let mut value = String::new();
    for index in 1..=manifest.count {
        let shard = store.get(&manifest.shard_key(key, index))?.ok_or_else(|| {
            SecurityError::Keyring(format!(
                "mobile companion shard {index}/{} missing",
                manifest.count
            ))
        })?;
        value.push_str(&shard);
    }
    Ok(Some(value))
}

fn write_sharded(
    store: &impl RawSecrets,
    key: &str,
    value: &str,
    threshold: Option<usize>,
) -> Result<(), SecurityError> {
    let previous = store.get(key)?.as_deref().and_then(Manifest::parse);
    let chunks = threshold
        .map(|limit| split_utf16(value, limit))
        .filter(|chunks| chunks.len() > 1);
    match chunks {
        None => store.set(key, value)?,
        Some(chunks) => {
            let manifest = Manifest {
                generation: previous
                    .map(|old| old.generation.wrapping_add(1))
                    .unwrap_or(FIRST_SHARD_GENERATION),
                count: chunks.len(),
            };
            for (offset, chunk) in chunks.iter().enumerate() {
                store.set(&manifest.shard_key(key, offset + 1), chunk)?;
            }
            store.set(key, &manifest.encode())?;
        }
    }
    if let Some(old) = previous {
        remove_shards(store, key, old);
    }
    Ok(())
}

fn delete_sharded(store: &impl RawSecrets, key: &str) -> Result<(), SecurityError> {
    if let Some(manifest) = store.get(key)?.as_deref().and_then(Manifest::parse) {
        for index in 1..=manifest.count {
            store.remove(&manifest.shard_key(key, index))?;
        }
    }
    store.remove(key)
}

/// 新值已提交后清掉上一代分片；删不掉只记日志，不让已成功的写入报错。
fn remove_shards(store: &impl RawSecrets, key: &str, manifest: Manifest) {
    for index in 1..=manifest.count {
        if let Err(error) = store.remove(&manifest.shard_key(key, index)) {
            tracing::warn!(%error, index, "mobile companion: stale keyring shard not removed");
        }
    }
}

/// 按 UTF-16 码元数切片，只在字符边界上切；单个字符超过阈值时独占一片。
fn split_utf16(value: &str, limit: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len = 0;
    for ch in value.chars() {
        let len = ch.len_utf16();
        if current_len + len > limit && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            current_len = 0;
        }
        current.push(ch);
        current_len += len;
    }
    if !current.is_empty() || chunks.is_empty() {
        chunks.push(current);
    }
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    const KEY: &str = "tenant:user:mobile_companion";
    const LIMIT: usize = 8;

    #[derive(Default)]
    struct MemoryStore(RefCell<BTreeMap<String, String>>);

    impl RawSecrets for MemoryStore {
        fn get(&self, key: &str) -> Result<Option<String>, SecurityError> {
            Ok(self.0.borrow().get(key).cloned())
        }
        fn set(&self, key: &str, value: &str) -> Result<(), SecurityError> {
            self.0.borrow_mut().insert(key.into(), value.into());
            Ok(())
        }
        fn remove(&self, key: &str) -> Result<(), SecurityError> {
            self.0.borrow_mut().remove(key);
            Ok(())
        }
    }

    impl MemoryStore {
        fn shard_keys(&self) -> Vec<String> {
            let prefix = format!("{KEY}{SHARD_KEY_SEPARATOR}");
            self.0
                .borrow()
                .keys()
                .filter(|key| key.starts_with(&prefix))
                .cloned()
                .collect()
        }
        fn longest_shard(&self) -> usize {
            let map = self.0.borrow();
            self.shard_keys()
                .iter()
                .filter_map(|key| map.get(key))
                .map(|value| value.encode_utf16().count())
                .max()
                .unwrap_or(0)
        }
    }

    #[test]
    fn value_over_threshold_is_sharded_and_reads_back() {
        let store = MemoryStore::default();
        let value = "{\"devices\":\"0123456789abcdefghij\"}";
        write_sharded(&store, KEY, value, Some(LIMIT)).unwrap();
        assert!(store.shard_keys().len() > 1);
        assert!(store.longest_shard() <= LIMIT);
        assert!(Manifest::parse(&store.get(KEY).unwrap().unwrap()).is_some());
        assert_eq!(read_sharded(&store, KEY).unwrap().as_deref(), Some(value));
    }

    #[test]
    fn shards_respect_utf16_boundaries() {
        let value = "ab😀cd😀ef";
        let chunks = split_utf16(value, 3);
        assert!(chunks.iter().all(|c| c.encode_utf16().count() <= 3));
        assert_eq!(chunks.concat(), value);
    }

    #[test]
    fn shrinking_removes_stale_shards() {
        let store = MemoryStore::default();
        write_sharded(&store, KEY, &"x".repeat(LIMIT * 4), Some(LIMIT)).unwrap();
        assert_eq!(store.shard_keys().len(), 4);

        write_sharded(&store, KEY, &"y".repeat(LIMIT * 2), Some(LIMIT)).unwrap();
        assert_eq!(store.shard_keys().len(), 2);
        assert_eq!(
            read_sharded(&store, KEY).unwrap(),
            Some("y".repeat(LIMIT * 2))
        );

        // 缩到阈值以内：回到单条存储，分片全部清掉。
        write_sharded(&store, KEY, "{}", Some(LIMIT)).unwrap();
        assert!(store.shard_keys().is_empty());
        assert_eq!(read_sharded(&store, KEY).unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn legacy_single_entry_is_readable_and_migrates_on_write() {
        let store = MemoryStore::default();
        let legacy = "{\"cert_der\":\"abcdefghijklmnopqrstuvwxyz\"}";
        store.set(KEY, legacy).unwrap();
        assert_eq!(read_sharded(&store, KEY).unwrap().as_deref(), Some(legacy));

        write_sharded(&store, KEY, legacy, Some(LIMIT)).unwrap();
        assert!(!store.shard_keys().is_empty());
        assert_eq!(read_sharded(&store, KEY).unwrap().as_deref(), Some(legacy));
    }

    #[test]
    fn without_threshold_never_shards() {
        let store = MemoryStore::default();
        let value = "z".repeat(LIMIT * 10);
        write_sharded(&store, KEY, &value, None).unwrap();
        assert!(store.shard_keys().is_empty());
        assert_eq!(read_sharded(&store, KEY).unwrap(), Some(value));
    }

    #[test]
    fn delete_removes_manifest_and_every_shard() {
        let store = MemoryStore::default();
        write_sharded(&store, KEY, &"d".repeat(LIMIT * 3), Some(LIMIT)).unwrap();
        assert!(!store.shard_keys().is_empty());
        delete_sharded(&store, KEY).unwrap();
        assert!(store.shard_keys().is_empty());
        assert_eq!(store.get(KEY).unwrap(), None);
        // 未分片与不存在的条目也能删。
        write_sharded(&store, KEY, "{}", Some(LIMIT)).unwrap();
        delete_sharded(&store, KEY).unwrap();
        delete_sharded(&store, KEY).unwrap();
        assert_eq!(store.get(KEY).unwrap(), None);
    }

    #[test]
    fn missing_shard_is_an_error_and_absent_key_is_none() {
        let store = MemoryStore::default();
        assert_eq!(read_sharded(&store, KEY).unwrap(), None);
        write_sharded(&store, KEY, &"q".repeat(LIMIT * 3), Some(LIMIT)).unwrap();
        let first = store.shard_keys()[0].clone();
        store.remove(&first).unwrap();
        assert!(read_sharded(&store, KEY).is_err());
    }
}
