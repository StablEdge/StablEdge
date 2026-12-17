//! 持久授权登记（仅 Windows）：数据根下 `sandbox-grants/<工作区哈希>.json`，一个工作区一份。
//!
//! 登记是「授权铺到哪一步了」的唯一依据：`Complete` 且 SID、掩码、目录文件身份都对得上才跳过遍历；
//! `Pending`（铺到一半被取消、进程被杀）下次续铺。卸载、移除工作区、启动清孤儿都按登记撤授权，
//! 所以登记先于第一次写 ACL 落盘、撤干净之后才删。写入先写临时文件再改名，不会留下半份。

use super::windows_identity::FileIdentity;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const RECORD_VERSION: u32 = 1;
const RECORD_EXTENSION: &str = "json";
const TEMP_EXTENSION: &str = "json.tmp";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum GrantState {
    Pending,
    Complete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct GrantRecord {
    pub version: u32,
    /// 规范化后的工作区路径（`\\?\` 形式）。
    pub workspace: PathBuf,
    pub profile_name: String,
    pub sid: String,
    pub mask: u32,
    pub state: GrantState,
    /// 铺完的时刻（Unix 秒）。
    pub completed_at: Option<u64>,
    /// 工作区目录的文件身份：移走、改名后按它找回新位置。
    pub identity: Option<FileIdentity>,
}

impl GrantRecord {
    pub(super) fn new(
        workspace: PathBuf,
        profile_name: String,
        sid: String,
        mask: u32,
        identity: Option<FileIdentity>,
    ) -> Self {
        Self {
            version: RECORD_VERSION,
            workspace,
            profile_name,
            sid,
            mask,
            state: GrantState::Pending,
            completed_at: None,
            identity,
        }
    }

    /// 已铺完、且和本次要铺的完全一致（SID、掩码、目录还是同一个）。
    pub(super) fn satisfies(&self, sid: &str, mask: u32, identity: Option<FileIdentity>) -> bool {
        self.state == GrantState::Complete
            && self.sid == sid
            && self.mask == mask
            && identity.is_some()
            && self.identity == identity
    }

    /// 同一个目录、同一个 SID 上次铺到一半停了（取消、进程被杀、断电），这次是续铺。
    pub(super) fn interrupted(&self, sid: &str, identity: Option<FileIdentity>) -> bool {
        self.state == GrantState::Pending
            && self.sid == sid
            && identity.is_some()
            && self.identity == identity
    }

    pub(super) fn completed(mut self) -> Self {
        self.state = GrantState::Complete;
        self.completed_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|elapsed| elapsed.as_secs());
        self
    }
}

#[derive(Debug, Clone)]
pub(super) struct GrantStore {
    dir: PathBuf,
}

impl GrantStore {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub(super) fn file(&self, digest: &str) -> PathBuf {
        self.dir.join(format!("{digest}.{RECORD_EXTENSION}"))
    }

    pub(super) fn load(&self, digest: &str) -> Option<GrantRecord> {
        let text = std::fs::read(self.file(digest)).ok()?;
        serde_json::from_slice(&text).ok()
    }

    pub(super) fn store(&self, digest: &str, record: &GrantRecord) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let bytes = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
        let temp = self.dir.join(format!("{digest}.{TEMP_EXTENSION}"));
        let mut file = std::fs::File::create(&temp)?;
        std::io::Write::write_all(&mut file, &bytes)?;
        // 断电时登记要先于随后的 ACE 写入落盘：它是撤销的唯一依据，丢了 ACE 就成了无主残留。
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, self.file(digest))
    }

    pub(super) fn remove(&self, digest: &str) -> std::io::Result<()> {
        match std::fs::remove_file(self.file(digest)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// 全部登记（文件名去掉扩展名即工作区哈希）；读不出的跳过。
    pub(super) fn entries(&self) -> Vec<(String, GrantRecord)> {
        let Ok(dir) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        dir.flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension().and_then(|ext| ext.to_str()) != Some(RECORD_EXTENSION) {
                    return None;
                }
                let digest = path.file_stem()?.to_str()?.to_owned();
                Some((digest.clone(), self.load(&digest)?))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIGEST: &str = "ab12";
    const MASK: u32 = 0x1F;
    const SID: &str = "S-1-15-2-1-2-3-4-5-6-7";

    fn identity() -> Option<FileIdentity> {
        Some(FileIdentity {
            volume_serial: 7,
            file_index: 42,
        })
    }

    #[test]
    fn pending_then_complete_round_trips_and_only_complete_satisfies() {
        let tmp = tempfile::tempdir().unwrap();
        let store = GrantStore::new(tmp.path().join("grants"));
        let record = GrantRecord::new(
            PathBuf::from(r"\\?\C:\ws"),
            "p".into(),
            SID.into(),
            MASK,
            identity(),
        );
        store.store(DIGEST, &record).unwrap();
        let loaded = store.load(DIGEST).unwrap();
        assert_eq!(loaded, record);
        assert!(!loaded.satisfies(SID, MASK, identity()));
        assert!(loaded.interrupted(SID, identity()));
        assert!(!loaded.interrupted("S-1-15-2-9", identity()));
        assert!(!loaded.interrupted(SID, None));
        let done = loaded.completed();
        assert!(!done.interrupted(SID, identity()), "铺完的不算中断");
        store.store(DIGEST, &done).unwrap();
        let loaded = store.load(DIGEST).unwrap();
        assert!(loaded.satisfies(SID, MASK, identity()));
        // 掩码要完全一致：多一位（MASK 最低的空位）、少一位（最低位）都不算铺好。
        let missing = 1_u32 << MASK.trailing_ones();
        assert_eq!(MASK & missing, 0, "missing bit must not already be in MASK");
        assert!(!loaded.satisfies(SID, MASK | missing, identity()));
        let lowest = MASK & MASK.wrapping_neg();
        assert_ne!(lowest, 0, "MASK must have a bit to drop");
        assert!(!loaded.satisfies(SID, MASK & !lowest, identity()));
        assert!(!loaded.satisfies(SID, MASK, None));
        let moved = Some(FileIdentity {
            volume_serial: 7,
            file_index: 43,
        });
        assert!(!loaded.satisfies(SID, MASK, moved));
        assert_eq!(store.entries().len(), 1);
        store.remove(DIGEST).unwrap();
        store.remove(DIGEST).unwrap();
        assert!(store.entries().is_empty());
    }
}
