//! 沙箱自动回收的设置与触发（5e）。
//!
//! 设置存在 `<user_root>/worktrees/sandboxes/gc-policy.json`（宿主独占，随沙箱目录同一存储域），
//! 由设置页经 `subagent_sandbox_policy_{get,set}` 读写。槽位回收在启动与切换账号时跑一次（[`super::recover`]），
//! 运行期间每次归还槽位后最多每 [`AUTO_GC_INTERVAL`] 跑一次。影子仓库回收（`shadow_gc.rs`）启动时不跑，
//! 只在归还槽位后按落盘的上次运行时间（`shadow_gc_schedule.rs`）跨重启每间隔最多一次。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::super::WorktreeError;

/// 仓库多少天没有子代理用过就回收它的空闲槽位（默认值与可选范围）。
pub const DEFAULT_IDLE_DAYS: u32 = 30;
pub const MIN_IDLE_DAYS: u32 = 1;
pub const MAX_IDLE_DAYS: u32 = 365;
/// 单个项目沙箱磁盘上限（GB）的可选范围；`None` 表示不限。
pub const MIN_REPO_GB: u32 = 1;
pub const MAX_REPO_GB: u32 = 1024;
/// 影子仓库（快照链加分支上的提交）超过这么大时每日回收记一条提醒（GB，可选范围同上）；只提醒、不删分支。
pub const DEFAULT_SHADOW_WARN_GB: u32 = 5;
const BYTES_PER_GB: u64 = 1024 * 1024 * 1024;
pub(super) const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;
const POLICY_FILE: &str = "gc-policy.json";
/// 运行期间两次自动回收的最小间隔（影子仓库回收按落盘时间算，跨重启同样生效）。
pub(super) const AUTO_GC_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
pub const ERROR_POLICY_INVALID: &str = "SANDBOX_POLICY_INVALID";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxGcPolicy {
    pub idle_days: u32,
    /// 单个项目（一个池加它的影子仓库）的磁盘上限，单位 GB；超出时从最久没用的空闲槽位删起。
    pub max_repo_gb: Option<u32>,
    /// 影子仓库的提醒阈值（GB），`None` 为不提醒。旧版设置文件没有这一项时取默认值。
    #[serde(default = "default_shadow_warn_gb")]
    pub shadow_warn_gb: Option<u32>,
}

fn default_shadow_warn_gb() -> Option<u32> {
    Some(DEFAULT_SHADOW_WARN_GB)
}

impl Default for SandboxGcPolicy {
    fn default() -> Self {
        Self {
            idle_days: DEFAULT_IDLE_DAYS,
            max_repo_gb: None,
            shadow_warn_gb: default_shadow_warn_gb(),
        }
    }
}

impl SandboxGcPolicy {
    pub fn validate(self) -> Result<Self, WorktreeError> {
        let idle_ok = (MIN_IDLE_DAYS..=MAX_IDLE_DAYS).contains(&self.idle_days);
        let gb_ok = |gb: Option<u32>| gb.is_none_or(|gb| (MIN_REPO_GB..=MAX_REPO_GB).contains(&gb));
        let cap_ok = gb_ok(self.max_repo_gb) && gb_ok(self.shadow_warn_gb);
        if idle_ok && cap_ok {
            Ok(self)
        } else {
            Err(WorktreeError::new(
                ERROR_POLICY_INVALID,
                format!(
                    "回收天数须在 {MIN_IDLE_DAYS}–{MAX_IDLE_DAYS}，磁盘上限须在 {MIN_REPO_GB}–{MAX_REPO_GB} GB"
                ),
            ))
        }
    }

    /// 早于这个时间点（毫秒）没用过的仓库算闲置。
    pub(super) fn idle_before(&self, now_ms: i64) -> i64 {
        now_ms - i64::from(self.idle_days) * MS_PER_DAY
    }

    pub(super) fn max_repo_bytes(&self) -> Option<u64> {
        self.max_repo_gb.map(|gb| u64::from(gb) * BYTES_PER_GB)
    }

    pub(super) fn shadow_warn_bytes(&self) -> Option<u64> {
        self.shadow_warn_gb.map(|gb| u64::from(gb) * BYTES_PER_GB)
    }
}

fn policy_path(user_root: &Path) -> PathBuf {
    super::sandboxes_root(user_root).join(POLICY_FILE)
}

/// 读设置；文件不在或内容无效时用默认值（无效内容记一条警告）。
pub fn load(user_root: &Path) -> SandboxGcPolicy {
    let Ok(raw) = std::fs::read(policy_path(user_root)) else {
        return SandboxGcPolicy::default();
    };
    match serde_json::from_slice::<SandboxGcPolicy>(&raw).map(SandboxGcPolicy::validate) {
        Ok(Ok(policy)) => policy,
        _ => {
            tracing::warn!("sandbox gc policy unreadable, using defaults");
            SandboxGcPolicy::default()
        }
    }
}

pub fn save(user_root: &Path, policy: SandboxGcPolicy) -> Result<SandboxGcPolicy, WorktreeError> {
    let policy = policy.validate()?;
    let path = policy_path(user_root);
    let write = || -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let body = serde_json::to_vec_pretty(&policy).map_err(std::io::Error::other)?;
        std::fs::write(&path, body)
    };
    write().map_err(|error| WorktreeError::new(super::ERROR_STORE_FAILED, error.to_string()))?;
    Ok(policy)
}

/// 超过磁盘上限时要删的槽位：`slots` 是 `(下标, 字节数, 最后使用时间, 可删)`，
/// 从最久没用的可删槽位删起，直到总量不超过 `cap`。返回要删的下标。
pub(super) fn over_cap_victims(slots: &[(usize, u64, i64, bool)], cap: u64) -> Vec<usize> {
    let mut total: u64 = slots.iter().map(|slot| slot.1).sum();
    let mut candidates: Vec<_> = slots.iter().filter(|slot| slot.3).collect();
    candidates.sort_by_key(|slot| slot.2);
    let mut victims = Vec::new();
    for (index, bytes, _, _) in candidates {
        if total <= cap {
            break;
        }
        total = total.saturating_sub(*bytes);
        victims.push(*index);
    }
    victims
}

fn last_auto_gc() -> &'static Mutex<Option<Instant>> {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    &LAST
}

/// 本进程距上次槽位回收超过 [`AUTO_GC_INTERVAL`]：是则把现在记为上次并返回 `true`。
fn claim_slots_gc() -> bool {
    let mut last = last_auto_gc().lock().unwrap_or_else(|e| e.into_inner());
    if last.is_some_and(|at| at.elapsed() < AUTO_GC_INTERVAL) {
        return false;
    }
    *last = Some(Instant::now());
    true
}

/// 归还槽位后调用：距上次槽位回收超过 [`AUTO_GC_INTERVAL`] 时后台跑一次槽位回收；
/// 距上次影子仓库回收（落盘时间）超过间隔时再回收留下旧链的影子仓库。
pub fn maybe_auto_gc(user_root: &Path) {
    let slots_due = claim_slots_gc();
    let shadow_due = super::shadow_gc_schedule::claim(user_root, super::now_ms());
    if !slots_due && !shadow_due {
        return;
    }
    let user_root = user_root.to_path_buf();
    tokio::spawn(async move {
        if slots_due {
            let policy = load(&user_root);
            match super::maintain::gc_slots_at(&user_root, super::now_ms(), &policy).await {
                Ok(done) if done.removed > 0 => {
                    tracing::info!(removed = done.removed, "sandbox auto gc")
                }
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "sandbox auto gc failed"),
            }
        }
        if shadow_due {
            super::shadow_gc::collect_auto(&user_root).await;
        }
    });
}

/// 启动 / 切换账号时的回收已经跑过，从现在起计间隔。
pub(super) fn mark_gc_ran() {
    *last_auto_gc().lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn victims_oldest_removable_first_until_under_cap() {
        let slots = [
            (0, 5, 30, true),
            (1, 5, 10, true),
            (2, 5, 20, false),
            (3, 5, 40, true),
        ];
        assert_eq!(over_cap_victims(&slots, 12), vec![1, 0]);
        assert!(over_cap_victims(&slots, 20).is_empty());
        // 可删的全删了也降不下来：只删可删的。
        assert_eq!(over_cap_victims(&slots, 0), vec![1, 0, 3]);
    }

    #[test]
    fn policy_roundtrip_and_validation() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), SandboxGcPolicy::default());
        let policy = SandboxGcPolicy {
            idle_days: 7,
            max_repo_gb: Some(20),
            shadow_warn_gb: None,
        };
        save(dir.path(), policy).unwrap();
        assert_eq!(load(dir.path()), policy);
        let bad = SandboxGcPolicy {
            idle_days: 0,
            ..SandboxGcPolicy::default()
        };
        assert_eq!(
            save(dir.path(), bad).unwrap_err().code,
            ERROR_POLICY_INVALID
        );
        let bad_cap = SandboxGcPolicy {
            idle_days: 7,
            max_repo_gb: Some(0),
            shadow_warn_gb: None,
        };
        assert!(save(dir.path(), bad_cap).is_err());
        let bad_warn = SandboxGcPolicy {
            shadow_warn_gb: Some(MAX_REPO_GB + 1),
            ..SandboxGcPolicy::default()
        };
        assert!(save(dir.path(), bad_warn).is_err());
        // 旧版设置文件没有提醒阈值：取默认值。
        std::fs::write(
            policy_path(dir.path()),
            br#"{"idleDays":7,"maxRepoGb":null}"#,
        )
        .unwrap();
        assert_eq!(
            load(dir.path()).shadow_warn_gb,
            Some(DEFAULT_SHADOW_WARN_GB)
        );
        std::fs::write(policy_path(dir.path()), b"{oops").unwrap();
        assert_eq!(load(dir.path()), SandboxGcPolicy::default());
    }
}
