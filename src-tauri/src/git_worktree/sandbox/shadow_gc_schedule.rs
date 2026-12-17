//! 沙箱回收的编排（问题 ㉑）：什么时候跑哪一部分。
//!
//! - 启动与切换账号（`maintain::recover`）：只回收槽位，不跑影子仓库回收。几个 GB 的影子仓库重打包要几分钟、
//!   吃几 GB 内存，期间占着池锁，沙箱派活、提交、合并都会卡住。
//! - 手动（保存回收设置、网关 `/secure/sandbox/gc`，即 [`super::gc`] → [`gc_at`]）：槽位，然后全部影子仓库，
//!   和以前一样；跑完记下时间。
//! - 每日自动（归还槽位后，`gc_policy::maybe_auto_gc`）：槽位按本进程内的间隔；影子仓库按落盘的上次运行时间
//!   （[`STAMP_FILE`]，和 `gc-policy.json` 同目录、同一存储域）跨重启每 [`AUTO_GC_INTERVAL`] 最多一次，
//!   且只回收留下旧链标记的仓库（`shadow_gc.rs` 的 `Scope::Abandoned`）。
//!
//! 时间文件读不到、内容损坏或时间在未来（时钟回拨）时按「从未运行」处理；写失败只记日志，
//! 并在本进程内记住这次时间，免得每次归还都重跑。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};

use super::super::WorktreeError;
use super::gc_policy::{SandboxGcPolicy, AUTO_GC_INTERVAL};
use super::maintain::{gc_slots_at, SandboxGc};
use super::{now_ms, sandboxes_root};

pub(super) const STAMP_FILE: &str = "shadow-gc-last.json";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    last_run_at_ms: i64,
}

/// 手动回收：槽位（[`gc_slots_at`]，持池锁），再回收全部影子仓库里的旧快照（池锁按仓库逐个拿），最后记下时间。
/// 槽位删光后留下的影子仓库不在这里删，由用户手动清理（`shadow_orphans.rs`）。
pub(super) async fn gc_at(
    user_root: &Path,
    now: i64,
    policy: &SandboxGcPolicy,
) -> Result<SandboxGc, WorktreeError> {
    let done = gc_slots_at(user_root, now, policy).await?;
    super::shadow_gc::collect(user_root, policy.shadow_warn_bytes()).await;
    record(user_root, now_ms());
    Ok(done)
}

/// 落盘失败时本进程记下的时间（按时间文件路径分开）；这把锁也让「读、判断、写」成为一步。
fn unsaved() -> &'static Mutex<HashMap<PathBuf, i64>> {
    static UNSAVED: OnceLock<Mutex<HashMap<PathBuf, i64>>> = OnceLock::new();
    UNSAVED.get_or_init(Default::default)
}

fn interval_ms() -> i64 {
    AUTO_GC_INTERVAL.as_millis() as i64
}

pub(super) fn stamp_path(user_root: &Path) -> PathBuf {
    sandboxes_root(user_root).join(STAMP_FILE)
}

/// 记下的上次运行时间；没有文件或内容无效时为 `None`。
pub(super) fn read(path: &Path) -> Option<i64> {
    let raw = std::fs::read(path).ok()?;
    match serde_json::from_slice::<Stamp>(&raw) {
        Ok(stamp) => Some(stamp.last_run_at_ms),
        Err(_) => {
            tracing::warn!("shadow gc stamp unreadable, treated as never run");
            None
        }
    }
}

fn write(path: &Path, now_ms: i64, unsaved: &mut HashMap<PathBuf, i64>) {
    let body = serde_json::to_vec(&Stamp {
        last_run_at_ms: now_ms,
    })
    .map_err(std::io::Error::other);
    match body.and_then(|body| std::fs::write(path, body)) {
        Ok(()) => {
            unsaved.remove(path);
        }
        Err(error) => {
            tracing::warn!(%error, "shadow gc stamp not written");
            unsaved.insert(path.to_path_buf(), now_ms);
        }
    }
}

/// 每日自动回收前调用：距上次影子回收不到间隔时返回 `false`；否则把 `now_ms` 记为这次运行时间并返回 `true`。
/// 先记再跑：中途失败或退出也要等满间隔，免得几 GB 的重打包被反复触发。
/// 沙箱目录还不存在（没有影子仓库）时返回 `false`，什么都不写。
pub(super) fn claim(user_root: &Path, now_ms: i64) -> bool {
    if !sandboxes_root(user_root).is_dir() {
        return false;
    }
    let path = stamp_path(user_root);
    let mut unsaved = unsaved().lock().unwrap_or_else(PoisonError::into_inner);
    let last = read(&path).max(unsaved.get(&path).copied());
    if last.is_some_and(|at| at <= now_ms && now_ms - at < interval_ms()) {
        return false;
    }
    write(&path, now_ms, &mut unsaved);
    true
}

/// 手动回收跑完后记下时间：之后的自动回收从这里计间隔。
fn record(user_root: &Path, now_ms: i64) {
    if !sandboxes_root(user_root).is_dir() {
        return;
    }
    let mut unsaved = unsaved().lock().unwrap_or_else(PoisonError::into_inner);
    write(&stamp_path(user_root), now_ms, &mut unsaved);
}
