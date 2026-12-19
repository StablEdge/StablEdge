//! portal 选好的画面：宿主生成的 `id`（`FocusTarget::Portal { id }`，存进前端设定，跨重启不变）
//! 对应本进程内开着的流 `handle`（[`portal::PortalGrant`]）。
//!
//! restore token 存在用户目录下的 [`STORE_FILE`]（权限 0600），不进前端设定，也不进 `focus.db`：
//! token 每次 `Start` 都换新的，宿主当场覆盖最省事；单独成文件不用给 `focus.db` 升版本，旧版应用
//! 不受影响。文件读写失败只记日志，最坏是下次多弹一次系统框。
//!
//! 什么时候开流只有两处，都在用户点了之后：选择器里点「选择屏幕…／选择窗口…」（[`select`]）、
//! 开始盯梢时这一路还没开（[`ensure_open`]，桌面可能再弹一次框）。取帧（[`capture`]）只取开着的。
//! 不再用的流由前端调 `focus_portal_release` 关掉；应用退出时 `app_lifecycle::run_events` 调
//! `portal::close_all`。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::portal::{self, PortalError, PortalGrant, PortalRequest};
use super::PickedKind;
use crate::focus::capture::CaptureError;

pub(crate) const STORE_FILE: &str = "focus-portal-sources.json";

/// 开着的一路流。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Open {
    handle: String,
    kind: PickedKind,
    size: Option<(u32, u32)>,
}

static OPEN: Mutex<Option<HashMap<String, Open>>> = Mutex::new(None);

fn open_sources() -> MutexGuard<'static, Option<HashMap<String, Open>>> {
    OPEN.lock().unwrap_or_else(|e| e.into_inner())
}

/// 存在文件里的一路（按 `id`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SavedSource {
    pub kind: SavedKind,
    #[serde(default)]
    pub restore_token: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SavedKind {
    Monitor,
    Window,
}

impl From<PickedKind> for SavedKind {
    fn from(kind: PickedKind) -> Self {
        match kind {
            PickedKind::Monitor => Self::Monitor,
            PickedKind::Window => Self::Window,
        }
    }
}

/// 开好的一路，给命令层回前端。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Opened {
    pub id: String,
    pub kind: PickedKind,
    pub size: Option<(u32, u32)>,
}

fn store_path(user_root: &Path) -> PathBuf {
    user_root.join(STORE_FILE)
}

/// 读不到、解析不了都按空的算（最坏多弹一次框）。
pub(crate) fn load(user_root: &Path) -> HashMap<String, SavedSource> {
    let path = store_path(user_root);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            tracing::warn!(%error, "focus portal sources file unreadable; starting empty");
            HashMap::new()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
        Err(error) => {
            tracing::warn!(%error, "focus portal sources file could not be read");
            HashMap::new()
        }
    }
}

/// 先写临时文件（0600）再改名，写坏一半不会留下半截的 JSON。
fn save(user_root: &Path, sources: &HashMap<String, SavedSource>) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let path = store_path(user_root);
    let temp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(sources)?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&temp)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    std::fs::rename(&temp, &path)
}

fn remember(user_root: &Path, id: &str, grant: &PortalGrant) {
    let mut sources = load(user_root);
    sources.insert(
        id.to_owned(),
        SavedSource {
            kind: grant.kind.into(),
            restore_token: grant.restore_token.clone(),
            width: grant.size.map(|(width, _)| width),
            height: grant.size.map(|(_, height)| height),
        },
    );
    if let Err(error) = save(user_root, &sources) {
        tracing::warn!(%error, "focus portal restore token could not be saved");
    }
}

/// 登记一路刚开的流；同一个 `id` 已经开着另一路（重复点了恢复）就关掉旧的。
fn register(user_root: &Path, id: String, grant: PortalGrant) -> Opened {
    remember(user_root, &id, &grant);
    let opened = Opened {
        id: id.clone(),
        kind: grant.kind,
        size: grant.size,
    };
    let entry = Open {
        handle: grant.handle,
        kind: grant.kind,
        size: grant.size,
    };
    let previous = open_sources()
        .get_or_insert_with(HashMap::new)
        .insert(id, entry);
    if let Some(previous) = previous {
        portal::close(&previous.handle);
    }
    opened
}

/// portal 没了（桌面服务退出、换了会话）时丢掉后端缓存，下次问能力会重新选。
fn request(request: PortalRequest) -> Result<PortalGrant, PortalError> {
    portal::request(request).inspect_err(|error| {
        if matches!(error, PortalError::Unavailable(_)) {
            super::invalidate_backend();
        }
    })
}

/// 弹系统框选一路新的（阻塞，用户选多久就等多久）。
pub(crate) fn select(user_root: &Path, monitor: bool, window: bool) -> Result<Opened, PortalError> {
    let grant = request(PortalRequest {
        monitor,
        window,
        restore_token: None,
    })?;
    Ok(register(user_root, uuid::Uuid::new_v4().to_string(), grant))
}

/// 这一路开着就直接用；没开（应用重启过、流断过）就凭存着的 token 重开，桌面可能再弹一次框。阻塞。
pub(crate) fn ensure_open(user_root: &Path, id: &str) -> Result<Opened, PortalError> {
    let open = open_sources()
        .as_ref()
        .and_then(|all| all.get(id))
        .map(|open| {
            (
                open.handle.clone(),
                Opened {
                    id: id.to_owned(),
                    kind: open.kind,
                    size: open.size,
                },
            )
        });
    if let Some((handle, opened)) = open {
        // 表里有不等于还开着：选好之后、开始之前，用户可能点了「停止共享」或窗口关了。
        // 取一帧探活（锁外调），只有流确实没了才重开；还没出帧、协商中都算开着。
        match portal::capture(&handle).map_err(portal::to_capture_error) {
            Err(CaptureError::Gone(_)) => release(id),
            _ => return Ok(opened),
        }
    }
    let saved = load(user_root).remove(id);
    let grant = request(restore_request(saved))?;
    Ok(register(user_root, id.to_owned(), grant))
}

/// 恢复时只允许选上次那一类；不认识的 `id`（存的文件丢了）两类都让选。
pub(crate) fn restore_request(saved: Option<SavedSource>) -> PortalRequest {
    match saved {
        Some(saved) => PortalRequest {
            monitor: saved.kind == SavedKind::Monitor,
            window: saved.kind == SavedKind::Window,
            restore_token: saved.restore_token,
        },
        None => PortalRequest {
            monitor: true,
            window: true,
            restore_token: None,
        },
    }
}

/// 取开着的那一路的最新一帧；流没了就注销，下次开始盯梢时重开。
pub(crate) fn capture(id: &str) -> Result<image::RgbaImage, CaptureError> {
    let handle = open_sources()
        .as_ref()
        .and_then(|all| all.get(id))
        .map(|open| open.handle.clone())
        .ok_or_else(|| CaptureError::Gone("portal source is not open".to_owned()))?;
    portal::capture(&handle).map_err(|error| {
        let error = portal::to_capture_error(error);
        if matches!(error, CaptureError::Gone(_)) {
            release(id);
        }
        error
    })
}

/// 关掉这一路的流（选择器里取消、移除、专注结束时）；`forget` 时连存着的 token 一起删。
pub(crate) fn release(id: &str) {
    let removed = open_sources().as_mut().and_then(|all| all.remove(id));
    if let Some(open) = removed {
        portal::close(&open.handle);
    }
}

pub(crate) fn forget(user_root: &Path, id: &str) {
    release(id);
    let mut sources = load(user_root);
    if sources.remove(id).is_some() {
        if let Err(error) = save(user_root, &sources) {
            tracing::warn!(%error, "focus portal sources file could not be updated");
        }
    }
}

#[cfg(test)]
mod tests;
