//! portal 后端（Wayland）：xdg-desktop-portal ScreenCast 让用户在系统弹框里选一块屏或一扇窗，
//! 拿到一路 PipeWire 画面流；每路流一条线程只留最新一帧，取帧就拿它的拷贝（画面没变时合成器
//! 不发新帧，帧旧不算错）。
//!
//! 接口按接口约定 2.3「21:5x 改定」：全是阻塞函数，总负责用 `spawn_blocking` 调。
//! - `request`：`CreateSession` → `SelectSources`（version ≥ 4 时 `persist_mode=2`，有 token 带
//!   `restore_token`）→ `Start` → `OpenPipeWireRemote`；每次 `Start` 给的新 token 都在
//!   [`PortalGrant::restore_token`] 里交回去存，旧的随即作废。
//! - `handle` 只在本进程里有效；跨重启的标识与 token 的存放归总负责。
//! - 还没收到第一帧是 `NoFrameYet`（→ Failed）；流断、portal 会话 `Closed` 是 Gone。
//! - 这个程序在没有桌面的机器上也会跑：只有 `request` 开流时才初始化、连接 PipeWire。
//!
//! 文件：`dbus.rs` portal 调用，`session.rs` portal 会话，`bus.rs` 总线连接与预检，
//! `wait.rs` 等待与取消，`results.rs` 解读结果，`stream.rs` PipeWire 线程，
//! `params.rs` 协商参数，`format.rs` 像素转换，`pw_version.rs` 运行库版本。

mod bus;
mod dbus;
mod format;
mod params;
mod pw_version;
mod results;
mod session;
mod stream;
#[cfg(test)]
mod tests;
mod wait;

use std::collections::HashMap;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use super::{PickedKind, Unavailable};
use crate::focus::capture::CaptureError;

/// 开好流后最多等这么久拿到第一帧再返回：选择器紧接着就要取缩略图，
/// 合成器一般几十毫秒内发出首帧；等不到也照常返回，取帧报 `NoFrameYet`。
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(2);
const FIRST_FRAME_POLL: Duration = Duration::from_millis(20);
/// 退出收尾时最多等各路 PipeWire 线程这么久；卡住的放手不管，进程退出时自然回收。
const CLOSE_ALL_WAIT: Duration = Duration::from_secs(2);
/// `close_all` 之后不再登记新流（只在应用退出时调，不复位）。
static CLOSING: AtomicBool = AtomicBool::new(false);

/// `probe` 的结果：ScreenCast 接口版本与能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct PortalProbe {
    pub version: u32,
    pub monitor: bool,
    pub window: bool,
    /// 能记住选择（version ≥ 4，restore token 有用）。
    pub persist: bool,
    /// 能让画面里不带鼠标。
    pub cursor_hidden: bool,
}

/// 要哪类来源；两样都为 true 时系统框里两类都能选。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct PortalRequest {
    pub monitor: bool,
    pub window: bool,
    /// 上次 `Start` 给的 token；桌面认得时不弹框直接接上，失效时系统会再弹一次。
    pub restore_token: Option<String>,
}

/// 用户选好、已经开着的一路流。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PortalGrant {
    /// 我们生成的 uuid，只在本进程里有效。
    pub handle: String,
    pub kind: PickedKind,
    /// portal 报的流尺寸（逻辑像素，可能和帧的实际像素不同）；没报时为空。
    pub size: Option<(u32, u32)>,
    /// 这次 `Start` 给的新 token；桌面不支持记住选择时为空。
    pub restore_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PortalError {
    /// 没有 portal、版本太低，或者要的来源类型给不出来。
    Unavailable(String),
    /// 用户在系统框里取消：前端不提示。
    Cancelled,
    /// 系统拒绝（权限、策略），或请求以取消以外的方式结束。
    Denied,
    /// portal 会话已关（用户点了停止共享），或者 handle 不认得。
    Closed,
    /// PipeWire 流断了、出错了。
    StreamEnded,
    Stream(String),
    /// 协商下来的格式或缓冲类型用不了，或者帧数据不完整。
    Negotiation(String),
    /// 流开着但还没收到第一帧。
    NoFrameYet,
    Bus(String),
}

impl fmt::Display for PortalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable(why) => write!(f, "screencast portal unavailable: {why}"),
            Self::Cancelled => f.write_str("screencast selection cancelled"),
            Self::Denied => f.write_str("screencast request denied"),
            Self::Closed => f.write_str("screencast session closed"),
            Self::StreamEnded => f.write_str("pipewire stream ended"),
            Self::Stream(why) => write!(f, "pipewire stream: {why}"),
            Self::Negotiation(why) => write!(f, "pipewire negotiation: {why}"),
            Self::NoFrameYet => f.write_str("no frame received yet"),
            Self::Bus(why) => write!(f, "d-bus: {why}"),
        }
    }
}

/// 换成盯梢认的错误种类：会话或流没了、被拒 → Gone（停止盯梢，提示重新选）；其余 → Failed（会重试）。
pub(crate) fn to_capture_error(e: PortalError) -> CaptureError {
    match &e {
        PortalError::Closed | PortalError::StreamEnded | PortalError::Denied => {
            CaptureError::Gone(e.to_string())
        }
        _ => CaptureError::Failed(e.to_string()),
    }
}

/// 读 ScreenCast 的版本与能力；不弹框、不连 PipeWire，最多等几秒。
/// - 没有会话总线：`Other("no session bus: …")`；
/// - 总线上没有、也拉不起 portal，或它不实现 ScreenCast、启动超时：`NoPortal`；
/// - 没有 PipeWire socket：`Other("no pipewire socket")`；
/// - libpipewire 比 0.3.48 还老：`Other("pipewire … is older than 0.3.48")`；
/// - 两类来源都给不出时仍返回 Ok，由调用方判成 `NoSourceTypes`。
pub(crate) fn probe() -> Result<PortalProbe, Unavailable> {
    dbus::probe()
}

/// 开着的一路：先停 PipeWire 线程（字段按声明顺序 drop），再关 portal 会话。
struct Active {
    stream: stream::StreamHandle,
    session: session::Session,
}

fn table() -> MutexGuard<'static, HashMap<String, Arc<Active>>> {
    static TABLE: OnceLock<Mutex<HashMap<String, Arc<Active>>>> = OnceLock::new();
    TABLE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// portal 没报 `source_type` 时（老版本）按请求推：只要了窗口就是窗口，否则当显示器。
fn fallback_kind(req: &PortalRequest) -> PickedKind {
    if req.window && !req.monitor {
        PickedKind::Window
    } else {
        PickedKind::Monitor
    }
}

/// 弹系统框让用户选（带有效 token 时可能不弹），选好后开流并登记；阻塞到用户操作完，
/// 或被 [`cancel_pending`] 打断（返回 `Cancelled`）。
pub(crate) fn request(req: PortalRequest) -> Result<PortalGrant, PortalError> {
    if CLOSING.load(Ordering::SeqCst) {
        return Err(PortalError::Cancelled);
    }
    let pending = wait::Pending::register();
    let dbus::Started {
        session,
        stream: picked,
        restore_token,
        remote,
    } = dbus::start(&req, &pending)?;
    tracing::info!(
        node = picked.node_id,
        libpipewire = %pw_version::library_version(),
        "focus portal: screencast started"
    );
    // 开流失败时 `session` 在这里被 drop，系统那边的会话随之关掉。
    let stream = stream::spawn(remote, picked.node_id)?;
    let deadline = Instant::now() + FIRST_FRAME_WAIT;
    while !stream.settled() && !pending.is_cancelled() && Instant::now() < deadline {
        std::thread::sleep(FIRST_FRAME_POLL);
    }
    // 选完到开好流之间被取消：刚开的流和会话都不要了。
    if pending.is_cancelled() {
        return Err(PortalError::Cancelled);
    }
    let handle = uuid::Uuid::new_v4().to_string();
    let kind = picked.kind.unwrap_or_else(|| fallback_kind(&req));
    let active = Arc::new(Active { stream, session });
    {
        let mut table = table();
        // 在锁里查：close_all 先置标志再清表，这里要么赶在清表前登记、要么看到标志。
        if !CLOSING.load(Ordering::SeqCst) {
            table.insert(handle.clone(), active);
            return Ok(PortalGrant {
                handle,
                kind,
                size: picked.size,
                restore_token,
            });
        }
    }
    // 没登记上的流与会话在锁外随 `active` 释放。
    Err(PortalError::Cancelled)
}

/// 最新一帧（阻塞，给盯梢的取帧线程用）；画面静止时返回最后一帧。
pub(crate) fn capture(handle: &str) -> Result<image::RgbaImage, PortalError> {
    let active = table().get(handle).cloned().ok_or(PortalError::Closed)?;
    if active.session.is_closed() {
        forget(handle, "portal session closed");
        return Err(PortalError::Closed);
    }
    let frame = active.stream.latest();
    if matches!(frame, Err(PortalError::StreamEnded)) {
        forget(handle, "pipewire stream ended");
    }
    frame
}

/// 会话或流已经没了：从表里拿掉，资源在最后一个引用放下时释放（不在持锁时做）。
fn forget(handle: &str, why: &str) {
    tracing::info!(handle, why, "focus portal: dropping stream");
    let removed = table().remove(handle);
    drop(removed);
}

/// 关掉这路流与 portal 会话（取消选择、盯梢结束时）；不认得的 handle 什么也不做。
pub(crate) fn close(handle: &str) {
    let removed = table().remove(handle);
    drop(removed);
}

/// 打断此刻所有还在等用户操作的 `request`：它们关掉系统框、返回 `Cancelled`。
/// 之后才开始的 `request` 不受影响；没有在等的就什么也不做。不阻塞。
pub(crate) fn cancel_pending() {
    wait::cancel_all();
}

/// 关掉全部流并打断在等的 `request`（应用退出收尾）；之后的 `request` 都返回 `Cancelled`。
/// 不等 portal 回复，等各路 PipeWire 线程退出最多 [`CLOSE_ALL_WAIT`]。
pub(crate) fn close_all() {
    CLOSING.store(true, Ordering::SeqCst);
    wait::cancel_all();
    let all: Vec<Arc<Active>> = table().drain().map(|(_, active)| active).collect();
    if all.is_empty() {
        return;
    }
    // 放到另一条线程上释放：各路 drop 要 join 自己的线程，卡住一路不能拖住退出。
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let spawned = std::thread::Builder::new()
        .name("focus-portal-close".to_owned())
        .spawn(move || {
            drop(all);
            let _ = done_tx.send(());
        });
    // 开不出线程时闭包连同 `all` 已在这里释放完，下面的 recv 立刻返回。
    if let Err(e) = spawned {
        tracing::warn!(error = %e, "focus portal: close thread");
    }
    if let Err(mpsc::RecvTimeoutError::Timeout) = done_rx.recv_timeout(CLOSE_ALL_WAIT) {
        tracing::warn!("focus portal: stream threads still running at exit");
    }
}
