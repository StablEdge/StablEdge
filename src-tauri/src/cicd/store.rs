//! `cicd` 存储域（`<user_root>/cicd/`）：项目绑定 + 跟踪中的运行（CI/CD 对话见 `conversations`）。
//! 都只是非敏感元数据。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::codes;
use super::constants as c;
use super::types::{CicdBinding, CicdRunState, CicdTrackOrigin};
use crate::forge::types::{ForgeError, ForgePlatform, ForgeResult};

/// 跟踪项：一次推送的提交，或一次手动 / Agent 触发。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedRun {
    /// 跟踪项唯一键。
    pub key: String,
    pub repo_root: String,
    pub platform: ForgePlatform,
    pub account_key: String,
    pub repo_path: String,
    pub commit: String,
    pub branch: Option<String>,
    pub origin: CicdTrackOrigin,
    pub thread_id: Option<String>,
    /// GitHub 手动触发：用于匹配 run 的 workflow 文件名。
    pub workflow_id: Option<String>,
    /// 开始跟踪的时间（RFC 3339，GitHub 匹配 run 用）。
    pub since: String,
    pub started_ms: i64,
    /// 已知运行的最后状态。
    #[serde(default)]
    pub runs: BTreeMap<String, CicdRunState>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BindingsFile {
    pub(super) version: u32,
    #[serde(default)]
    pub(super) projects: BTreeMap<String, CicdBinding>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrackedFile {
    version: u32,
    #[serde(default)]
    runs: Vec<TrackedRun>,
}

static LOCK: Mutex<()> = Mutex::new(());

pub(super) fn store_failed(what: &str) -> ForgeError {
    ForgeError::new(codes::STORE_FAILED, format!("{what}失败"))
}

/// 域内所有文件共用一把锁：读改写期间不让其它写入插进来。
pub(super) fn lock(what: &str) -> ForgeResult<MutexGuard<'static, ()>> {
    LOCK.lock().map_err(|_| store_failed(what))
}

/// 存储上下文。
#[derive(Debug, Clone)]
pub struct CicdStore {
    pub dir: PathBuf,
}

impl CicdStore {
    pub fn new(user_root: &Path) -> Self {
        Self {
            dir: user_root.join(crate::state::paths::CICD),
        }
    }

    pub(super) fn read<T: DeserializeOwned + Default>(&self, file: &str) -> ForgeResult<T> {
        match std::fs::read(self.dir.join(file)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
            Err(_) => Err(store_failed("读取 CI/CD 记录")),
        }
    }

    /// 先写临时文件再重命名。
    pub(super) fn write<T: Serialize>(&self, file: &str, value: &T) -> ForgeResult<()> {
        std::fs::create_dir_all(&self.dir).map_err(|_| store_failed("创建 CI/CD 目录"))?;
        let data =
            serde_json::to_vec_pretty(value).map_err(|_| store_failed("序列化 CI/CD 记录"))?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)
            .map_err(|_| store_failed("写入 CI/CD 记录"))?;
        std::io::Write::write_all(&mut tmp, &data).map_err(|_| store_failed("写入 CI/CD 记录"))?;
        tmp.persist(self.dir.join(file))
            .map_err(|_| store_failed("写入 CI/CD 记录"))?;
        Ok(())
    }

    pub fn binding(&self, repo_root: &str) -> ForgeResult<CicdBinding> {
        let _guard = LOCK.lock().map_err(|_| store_failed("读取项目绑定"))?;
        let file: BindingsFile = self.read(c::BINDINGS_FILE)?;
        Ok(file.projects.get(repo_root).cloned().unwrap_or_default())
    }

    /// 读改写某个项目的绑定；全空时删除条目。
    pub fn update_binding(
        &self,
        repo_root: &str,
        change: impl FnOnce(&mut CicdBinding),
    ) -> ForgeResult<CicdBinding> {
        let _guard = LOCK.lock().map_err(|_| store_failed("写入项目绑定"))?;
        let mut file: BindingsFile = self.read(c::BINDINGS_FILE)?;
        let mut binding = file.projects.remove(repo_root).unwrap_or_default();
        change(&mut binding);
        if binding != CicdBinding::default() {
            file.projects.insert(repo_root.to_string(), binding.clone());
        }
        file.version = c::STORE_VERSION;
        self.write(c::BINDINGS_FILE, &file)?;
        Ok(binding)
    }

    /// 账号被删除后清掉引用它的绑定（下次自动重新选择）。
    pub fn forget_account(&self, account_key: &str) -> ForgeResult<()> {
        let _guard = LOCK.lock().map_err(|_| store_failed("写入项目绑定"))?;
        let mut file: BindingsFile = self.read(c::BINDINGS_FILE)?;
        let mut changed = false;
        for binding in file.projects.values_mut() {
            if binding.account_key.as_deref() == Some(account_key) {
                binding.account_key = None;
                changed = true;
            }
        }
        if changed {
            file.version = c::STORE_VERSION;
            self.write(c::BINDINGS_FILE, &file)?;
        }
        Ok(())
    }

    pub fn tracked(&self) -> ForgeResult<Vec<TrackedRun>> {
        let _guard = LOCK.lock().map_err(|_| store_failed("读取跟踪记录"))?;
        Ok(self.read::<TrackedFile>(c::TRACKED_FILE)?.runs)
    }

    /// 读改写跟踪列表（tracker 与命令并发登记时不丢条目）；超过上限丢最早的。
    pub fn update_tracked(&self, change: impl FnOnce(&mut Vec<TrackedRun>)) -> ForgeResult<()> {
        let _guard = LOCK.lock().map_err(|_| store_failed("写入跟踪记录"))?;
        let mut runs = self.read::<TrackedFile>(c::TRACKED_FILE)?.runs;
        change(&mut runs);
        if runs.len() > c::TRACK_MAX_ENTRIES {
            let extra = runs.len() - c::TRACK_MAX_ENTRIES;
            runs.drain(..extra);
        }
        self.write(
            c::TRACKED_FILE,
            &TrackedFile {
                version: c::STORE_VERSION,
                runs,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binding_roundtrip_and_cleanup() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = CicdStore::new(dir.path());
        assert_eq!(store.binding("r").expect("read"), CicdBinding::default());
        store
            .update_binding("r", |b| b.account_key = Some("github/github.com/a".into()))
            .expect("write");
        assert_eq!(
            store.binding("r").expect("read").account_key.as_deref(),
            Some("github/github.com/a")
        );
        store.forget_account("github/github.com/a").expect("forget");
        assert_eq!(store.binding("r").expect("read"), CicdBinding::default());
    }

    #[test]
    fn tracked_roundtrip_and_corrupt_file_is_empty() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = CicdStore::new(dir.path());
        assert!(store.tracked().expect("read").is_empty());
        std::fs::create_dir_all(&store.dir).expect("mkdir");
        std::fs::write(store.dir.join(c::TRACKED_FILE), "{broken").expect("write");
        assert!(store.tracked().expect("read").is_empty());
        let run = TrackedRun {
            key: "k".into(),
            repo_root: "r".into(),
            platform: ForgePlatform::Github,
            account_key: "a".into(),
            repo_path: "o/r".into(),
            commit: "abc1234".into(),
            branch: Some("main".into()),
            origin: CicdTrackOrigin::Push,
            thread_id: None,
            workflow_id: None,
            since: "2024-01-01T00:00:00Z".into(),
            started_ms: 1,
            runs: BTreeMap::new(),
        };
        let saved = run.clone();
        store
            .update_tracked(move |runs| runs.push(saved))
            .expect("save");
        assert_eq!(store.tracked().expect("read"), vec![run]);
    }
}
