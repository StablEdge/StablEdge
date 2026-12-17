//! 盯梢循环：按 [`WATCH_INTERVAL`] 取一帧，[`ChangeTracker`] 判定变了就发 `focus_change`，
//! 盯梢结束（被叫停、目标没了、连续取帧失败）发 `focus_watch_stopped`。
//!
//! 盯梢只发事件、不碰 agent：变化之后做什么由订阅事件的一方决定。
//! 取帧循环只在 `focus-screen` 下编译；登记表、叫停与停止事件终端盯梢也用，始终编译。

#[cfg(feature = "focus-screen")]
use super::{
    capture::{capture, CaptureError, FocusTarget},
    change::{ChangeTracker, PixelRect, Signature, TrackerConfig},
    region::{self, FocusRegions, RelativeRect},
    wallpaper,
};
use crate::ipc::constants::events as ipc_events;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

/// 取帧间隔。一秒一帧对"新消息、新输出"足够及时，4K 屏取帧加摘要也只占一个核的零头。
#[cfg(feature = "focus-screen")]
pub const WATCH_INTERVAL: std::time::Duration = std::time::Duration::from_millis(1000);

/// 连续这么多次取帧失败（不含最小化）就放弃：系统调用一直出错，再试也只是空转。
#[cfg(feature = "focus-screen")]
const MAX_CONSECUTIVE_FAILURES: u32 = 10;

/// 盯梢是谁起的：图形版（前端经宿主命令）还是终端版的专注 runner（`tui_bridge::focus`）。
/// 两边互斥要靠它分开：runner 起的盯梢不算「图形版正在专注」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchOwner {
    Gui,
    Runner,
}

/// 每帧现取的额外蒙版（比例坐标，追加在用户蒙版之后，总数仍不超过 [`region::MAX_MASKS`]）。
/// 终端版盯显示器时用它遮掉自己所在的窗口：窗口会挪动，所以不能在开始时定死。
/// 在取帧的阻塞线程里调用。
#[cfg(feature = "focus-screen")]
pub type ExtraMasks = Arc<dyn Fn() -> Vec<RelativeRect> + Send + Sync>;

struct WatchEntry {
    stop: Arc<AtomicBool>,
    owner: WatchOwner,
}

/// 正在运行的盯梢：id → 叫停标记与发起方。
static WATCHES: LazyLock<Mutex<HashMap<String, WatchEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// `focus_change` 事件 payload。
#[cfg(feature = "focus-screen")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FocusChangePayload {
    pub watch_id: String,
    pub target: FocusTarget,
    /// 相对上一次报出时的变化范围（裁切后画面内的像素坐标）。
    pub region: PixelRect,
    pub changed_cells: u32,
    pub total_cells: u32,
    /// 画面一直在动、攒够帧数才报出的（滚动中的日志）。
    pub forced: bool,
}

/// 盯梢为什么停了。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FocusStopReason {
    Requested,
    TargetGone,
    /// 只有画面与日志文件盯梢会报（终端盯梢不会）。
    #[cfg(any(feature = "focus-screen", feature = "gui"))]
    CaptureFailed,
}

/// `focus_watch_stopped` 事件 payload。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FocusWatchStoppedPayload {
    pub watch_id: String,
    pub reason: FocusStopReason,
    /// 给人看的原因；被叫停时为空。
    pub message: String,
}

/// 开始盯一个目标，返回盯梢 id。
///
/// 只盯 `regions` 留下的部分（见 [`region`]）。
/// `solid_wallpaper` 时盯梢期间桌面壁纸换成纯色（见 [`wallpaper`]）；换不了只记日志，盯梢照常。
#[cfg(feature = "focus-screen")]
pub fn start(target: FocusTarget, regions: FocusRegions, solid_wallpaper: bool) -> String {
    start_with(target, regions, solid_wallpaper, WatchOwner::Gui, None)
}

/// 同 [`start`]，另带发起方与每帧额外蒙版（终端版专注 runner 用）。事件全走宿主事件口。
#[cfg(feature = "focus-screen")]
pub fn start_with(
    target: FocusTarget,
    regions: FocusRegions,
    solid_wallpaper: bool,
    owner: WatchOwner,
    extra_masks: Option<ExtraMasks>,
) -> String {
    let (watch_id, stop) = register_as(owner);
    let run_id = watch_id.clone();
    crate::runtime::spawn_background(async move {
        // 换壁纸会向所有顶层窗口广播设置变更，卡住的窗口能拖上几秒，不能占着异步线程。
        let holds_wallpaper = solid_wallpaper && blocking(wallpaper::acquire).await;
        run(run_id, target, regions, extra_masks, stop).await;
        if holds_wallpaper {
            blocking(|| {
                wallpaper::release();
                Ok(())
            })
            .await;
        }
    });
    watch_id
}

/// 登记一个新盯梢，返回 id 与叫停标记。画面盯梢与终端盯梢（[`super::terminal_watch`]）共用。
pub(super) fn register() -> (String, Arc<AtomicBool>) {
    register_as(WatchOwner::Gui)
}

/// 同 [`register`]，记下发起方。
pub(super) fn register_as(owner: WatchOwner) -> (String, Arc<AtomicBool>) {
    let watch_id = uuid::Uuid::new_v4().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    WATCHES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(
            watch_id.clone(),
            WatchEntry {
                stop: stop.clone(),
                owner,
            },
        );
    (watch_id, stop)
}

/// 有没有不是 `owner` 起的盯梢还在跑（画面、终端、日志文件盯梢都算）。
pub fn has_watch_not_owned_by(owner: WatchOwner) -> bool {
    WATCHES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .values()
        .any(|entry| entry.owner != owner)
}

/// 盯梢循环退出：注销并经宿主事件口发 `focus_watch_stopped`。
pub(super) fn finish(watch_id: String, reason: FocusStopReason, message: String) {
    WATCHES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&watch_id);
    tracing::info!(watch_id, ?reason, "focus watch stopped");
    let payload = FocusWatchStoppedPayload {
        watch_id,
        reason,
        message,
    };
    if let Err(error) = crate::host::emit(ipc_events::FOCUS_WATCH_STOPPED, payload) {
        tracing::warn!(%error, "focus watch could not emit its stop");
    }
}

#[cfg(feature = "focus-screen")]
async fn blocking(f: impl FnOnce() -> Result<(), String> + Send + 'static) -> bool {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(())) => true,
        Ok(Err(error)) => {
            tracing::warn!(%error, "focus solid wallpaper failed");
            false
        }
        Err(error) => {
            tracing::warn!(%error, "focus solid wallpaper task failed");
            false
        }
    }
}

/// 叫停一个盯梢。不存在（已经停了）返回 `false`。
pub fn stop(watch_id: &str) -> bool {
    let removed = WATCHES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(watch_id);
    match removed {
        Some(entry) => {
            entry.stop.store(true, Ordering::SeqCst);
            true
        }
        None => false,
    }
}

/// 取一帧并算摘要；都在阻塞线程里做，4K 屏的像素遍历不该占 async 线程。
#[cfg(feature = "focus-screen")]
async fn sample(
    target: &FocusTarget,
    regions: &FocusRegions,
    extra_masks: Option<&ExtraMasks>,
) -> Result<Signature, CaptureError> {
    let target = target.clone();
    let regions = regions.clone();
    let extra_masks = extra_masks.cloned();
    tokio::task::spawn_blocking(move || {
        let regions = match extra_masks {
            Some(extra) => region::with_extra_masks(&regions, &extra()),
            None => regions,
        };
        capture(&target).map(|frame| Signature::from_rgba(&region::apply(frame, &regions)))
    })
    .await
    .unwrap_or_else(|error| Err(CaptureError::Failed(format!("取帧线程异常：{error}"))))
}

#[cfg(feature = "focus-screen")]
async fn run(
    watch_id: String,
    target: FocusTarget,
    regions: FocusRegions,
    extra_masks: Option<ExtraMasks>,
    stop: Arc<AtomicBool>,
) {
    let mut tracker = ChangeTracker::new(TrackerConfig::default());
    let mut failures = 0u32;
    let (reason, message) = loop {
        if stop.load(Ordering::SeqCst) {
            break (FocusStopReason::Requested, String::new());
        }
        match sample(&target, &regions, extra_masks.as_ref()).await {
            Ok(signature) => {
                failures = 0;
                if let Some(event) = tracker.observe(signature) {
                    let payload = FocusChangePayload {
                        watch_id: watch_id.clone(),
                        target: target.clone(),
                        region: event.region,
                        changed_cells: event.changed_cells as u32,
                        total_cells: event.total_cells as u32,
                        forced: event.forced,
                    };
                    if let Err(error) = crate::host::emit(ipc_events::FOCUS_CHANGE, payload) {
                        tracing::warn!(%error, "focus watch could not emit a change");
                    }
                }
            }
            Err(CaptureError::Hidden) => {
                // 还原后的第一帧和最小化前可能完全不同；重新当基线，免得把"还原"本身报成变化。
                tracker.reset();
            }
            Err(CaptureError::Gone(reason)) => break (FocusStopReason::TargetGone, reason),
            Err(CaptureError::Failed(reason)) => {
                failures += 1;
                tracker.reset();
                if failures >= MAX_CONSECUTIVE_FAILURES {
                    break (FocusStopReason::CaptureFailed, reason);
                }
            }
        }
        tokio::time::sleep(WATCH_INTERVAL).await;
    };
    finish(watch_id, reason, message);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopping_an_unknown_watch_is_a_no_op() {
        assert!(!stop("no-such-watch"));
    }

    #[test]
    fn watches_remember_who_started_them() {
        let (gui, _) = register();
        assert!(has_watch_not_owned_by(WatchOwner::Runner));
        let (runner, _) = register_as(WatchOwner::Runner);
        assert!(has_watch_not_owned_by(WatchOwner::Gui));
        assert!(stop(&gui));
        assert!(stop(&runner));
    }

    #[test]
    fn payloads_use_the_wire_names_the_frontend_reads() {
        let payload = FocusWatchStoppedPayload {
            watch_id: "w".to_owned(),
            reason: FocusStopReason::TargetGone,
            message: "这扇窗口已经关闭了".to_owned(),
        };
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json["reason"], "target_gone");
        assert_eq!(json["watch_id"], "w");
    }
}
