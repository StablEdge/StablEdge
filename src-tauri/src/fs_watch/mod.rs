//! 项目文件监听（0.4.5 任务 34-4）：外部改了文件，文件树 1 秒内反映出来。
//!
//! - [`worker`]：单个根的 notify 监听 + 去抖线程；
//! - [`batch`]：去抖与合并（受影响目录 / 已删除路径 / 溢出）；
//! - [`ignore_rules`]：`.gitignore` + `.git/info/exclude` + 固定目录 + 默认忽略目录；
//! - [`registry`]：窗口 → 监听根登记表，数量上限与降级。
//!
//! 只监听每个窗口当前活跃的工作区（前端切换时整体替换根列表）。任何失败都只记日志、
//! 不监听该根，前端照 34-3 的方式（切换校准 + 聚焦 / 手动刷新）工作。

#[cfg(feature = "gui")]
mod batch;
#[cfg(feature = "gui")]
pub mod codes;
pub mod constants;
#[cfg(feature = "gui")]
mod ignore_rules;
#[cfg(feature = "gui")]
mod registry;
#[cfg(feature = "gui")]
pub mod types;
#[cfg(feature = "gui")]
mod worker;

#[cfg(all(test, feature = "gui"))]
mod tests;
#[cfg(all(test, feature = "gui"))]
mod tests_changed_files;
#[cfg(all(test, feature = "gui"))]
mod tests_default_ignored_dirs;
#[cfg(all(test, feature = "gui"))]
mod tests_private_dirs;
#[cfg(all(test, feature = "gui"))]
mod tests_registry;

#[cfg(feature = "gui")]
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use std::sync::Arc;
#[cfg(feature = "gui")]
use std::sync::{LazyLock, Mutex};

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter};

#[cfg(feature = "gui")]
use crate::git_status::member_scope::path_is_inside;
#[cfg(feature = "gui")]
use crate::ipc::constants::events;
#[cfg(feature = "gui")]
use constants::{DISABLE_ENV, DISABLE_ENV_ON, FS_WATCH_HOST_ENABLED, LOG_TARGET};
#[cfg(feature = "gui")]
use registry::{Limits, Registry, Spawner};
#[cfg(feature = "gui")]
use types::FsWatchChangedPayload;
#[cfg(feature = "gui")]
use types::FsWatchStatus;
#[cfg(feature = "gui")]
use worker::{Sink, WatchHandle};

#[cfg(feature = "gui")]
static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

#[cfg(feature = "gui")]
const LIMITS: Limits = Limits {
    per_window: constants::MAX_ROOTS_PER_WINDOW,
    total: constants::MAX_ROOTS_TOTAL,
};

/// 宿主侧是否允许监听：编译期总开关 + 运行期环境变量。
#[cfg(feature = "gui")]
pub fn host_enabled() -> bool {
    host_enabled_with(
        FS_WATCH_HOST_ENABLED,
        std::env::var(DISABLE_ENV).ok().as_deref(),
    )
}

#[cfg(feature = "gui")]
fn host_enabled_with(compiled: bool, env_value: Option<&str>) -> bool {
    compiled && env_value != Some(DISABLE_ENV_ON)
}

// 监听只由图形版命令登记，变化经应用句柄发给登记的窗口。
#[cfg(feature = "gui")]
struct AppSpawner {
    app: AppHandle,
}

#[cfg(feature = "gui")]
impl Spawner for AppSpawner {
    fn spawn(&self, label: &str, root: &str) -> Result<WatchHandle, String> {
        let app = self.app.clone();
        let label = label.to_string();
        let sink: Sink = Arc::new(move |payload: FsWatchChangedPayload| {
            // 前端收到后会按需重拉 git 状态，先作废短 TTL 缓存，免得拿到改动前的结果。
            if payload.tracked_changed || payload.overflow {
                crate::git_status::status_cache::invalidate(Path::new(&payload.root));
            }
            if let Err(error) = app.emit_to(label.as_str(), events::FS_WATCH_CHANGED, payload) {
                tracing::warn!(target: LOG_TARGET, "推送 fs_watch_changed 失败: {error}");
            }
        });
        worker::spawn(Path::new(root), root.to_string(), sink)
    }
}

/// 只保留落在本窗口工作区边界内的本机目录；SSH 远程路径、越界路径一律不监听。
#[cfg(feature = "gui")]
fn within_allowed(roots: Vec<String>, allowed: &[PathBuf]) -> (Vec<String>, Vec<String>) {
    roots.into_iter().partition(|root| {
        let path = Path::new(root);
        path.is_absolute() && allowed.iter().any(|base| path_is_inside(path, base))
    })
}

/// 用 `roots` 替换窗口 `label` 的监听根。`allowed` 是该窗口的工作区边界。
#[cfg(feature = "gui")]
pub fn track_roots(
    app: &AppHandle,
    label: &str,
    roots: Vec<String>,
    allowed: &[PathBuf],
) -> FsWatchStatus {
    track_with(
        label,
        roots,
        allowed,
        host_enabled(),
        &AppSpawner { app: app.clone() },
    )
}

#[cfg(feature = "gui")]
fn track_with(
    label: &str,
    roots: Vec<String>,
    allowed: &[PathBuf],
    enabled: bool,
    spawner: &dyn Spawner,
) -> FsWatchStatus {
    let Ok(mut registry) = REGISTRY.lock() else {
        tracing::warn!(target: LOG_TARGET, "监听登记表不可用，本次不监听");
        return FsWatchStatus {
            enabled: false,
            watching: Vec::new(),
            skipped: roots,
        };
    };
    registry.prune_dead();
    if !enabled {
        registry.forget(label);
        return FsWatchStatus {
            enabled: false,
            watching: Vec::new(),
            skipped: roots,
        };
    }
    let (inside, outside) = within_allowed(roots, allowed);
    let mut status = registry.replace(label, inside, LIMITS, spawner);
    status.skipped.extend(outside);
    status
}

/// 窗口销毁：释放它的全部监听。
#[cfg(feature = "gui")]
pub fn forget_window(label: &str) {
    if let Ok(mut registry) = REGISTRY.lock() {
        registry.forget(label);
    }
}

#[cfg(all(test, feature = "gui"))]
fn watching_for_test(label: &str) -> Vec<String> {
    REGISTRY
        .lock()
        .map(|registry| registry.watching(label))
        .unwrap_or_default()
}

#[cfg(all(test, feature = "gui"))]
#[path = "tests_b5_metric.rs"]
mod tests_b5_metric;
