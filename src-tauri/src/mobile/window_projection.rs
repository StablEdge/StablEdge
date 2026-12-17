//! 图形版窗口的宿主投影（齐5）：主窗口经 `mobile_bridge_input` 送来投影输入与手机动作，这里交给
//! `business::view::window_state` 算帧、经连接表推给手机；后台循环按 [`WindowProjection::next_wake_ms`]
//! 补上 500ms 合并 flush、200ms 增量、限流重投与限时卡到点。推给手机的待处理项变了发
//! `mobile_bridge_needs` 给主窗口（同步手机表单）。
//!
//! 窗口送来过一次输入即算进入宿主投影（[`host_mode`]）：离线推送随之统一由 `push_watch` 发，
//! 窗口自己不再推。窗口改回自己投影（`ts`）时装桥发一次 `release`：清掉 host_mode 与这份投影。
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, Once};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::Notify;

use super::business::view::window_state::{BridgeAction, WindowProjection};
use super::business::view::{BridgeInput, Outgoing};
use super::devices::CompanionFile;
use super::events::{MobileBridgeNeedsPayload, MOBILE_BRIDGE_NEEDS};
use super::protocol::Frame;
use super::service::SERVICE;
use crate::ipc::constants::windows;

/// 两拍之间至少隔多久：截止时刻正落在当下时不空转。
const MIN_WAIT_MS: i64 = 10;

static WINDOW: LazyLock<Mutex<WindowProjection>> = LazyLock::new(Mutex::default);
static HOST_MODE: AtomicBool = AtomicBool::new(false);
static WAKE: Notify = Notify::const_new();
static STARTED: Once = Once::new();

/// 窗口是否已改走宿主投影（本进程内送来过输入）。
pub(super) fn host_mode() -> bool {
    HOST_MODE.load(Ordering::Relaxed)
}

fn lock() -> MutexGuard<'static, WindowProjection> {
    WINDOW
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 收下窗口的一份输入：旧的、重复的 seq 整份丢掉（返回 false）；动作同步处理完才返回。
/// 带 `release` 的那份清掉 host_mode（投影本身由 `apply` 丢掉），其余的置上。
/// 列为没变的对话宿主手里没有上一份时输入不收、动作照处理，也返回 false：窗口据此整份重送。
pub(super) fn submit(seq: u64, input: BridgeInput, actions: Vec<BridgeAction>) -> bool {
    let released = BridgeAction::releases(&actions);
    HOST_MODE.store(!released, Ordering::Relaxed);
    if !released {
        start();
    }
    let actions = paired_only(actions);
    let (out, needs, complete) = {
        let mut window = lock();
        if !window.accept(seq) {
            tracing::debug!(seq, "mobile bridge input: stale seq dropped");
            return false;
        }
        let out = window.apply(input, SERVICE.online_ids(), actions, now_ms());
        let complete = !window.take_incomplete();
        if !complete {
            tracing::warn!(
                seq,
                "mobile bridge input: unchanged thread unknown, asking for a full input"
            );
        }
        (out, window.take_needs_changed(), complete)
    };
    send(out, needs);
    WAKE.notify_one();
    complete
}

/// 只留已配对设备的动作；窗口转来的 device_id 不在设备账本里就丢掉。
fn paired_only(actions: Vec<BridgeAction>) -> Vec<BridgeAction> {
    if actions.iter().all(|action| action.device_id().is_none()) {
        return actions;
    }
    let file = CompanionFile::load(&super::feature::ledger_path());
    let paired = |device: &str| file.devices.iter().any(|d| d.device_id == device);
    let total = actions.len();
    let kept: Vec<BridgeAction> = actions
        .into_iter()
        .filter(|action| action.device_id().is_none_or(paired))
        .collect();
    let dropped = total - kept.len();
    if dropped > 0 {
        tracing::warn!(
            dropped,
            "mobile bridge input: actions for unpaired devices dropped"
        );
    }
    kept
}

fn send(out: Vec<Outgoing>, needs: Option<Vec<Value>>) {
    for item in out {
        let frame = Frame::new(&item.frame.kind, item.frame.body);
        SERVICE.push(item.device.as_deref(), &frame);
    }
    let Some(needs) = needs else {
        return;
    };
    let payload = MobileBridgeNeedsPayload { needs };
    let emitted = crate::host::context().and_then(|context| {
        context
            .emit_to(windows::MAIN, MOBILE_BRIDGE_NEEDS, payload)
            .map_err(|error| error.to_string())
    });
    if let Err(error) = emitted {
        tracing::warn!(%error, "mobile bridge needs: emit failed");
    }
}

fn start() {
    STARTED.call_once(|| {
        crate::runtime::spawn_background(run());
    });
}

/// 节奏循环：到点跑一拍；没人在线或无事可做时只等窗口的下一份输入。
async fn run() {
    loop {
        let now = now_ms();
        let (out, needs, wake) = {
            let mut window = lock();
            let out = window.tick(now);
            (out, window.take_needs_changed(), window.next_wake_ms(now))
        };
        send(out, needs);
        match wake {
            Some(at) => {
                let wait = u64::try_from((at - now).max(MIN_WAIT_MS)).unwrap_or_default();
                let _ = tokio::time::timeout(Duration::from_millis(wait), WAKE.notified()).await;
            }
            None => WAKE.notified().await,
        }
    }
}
