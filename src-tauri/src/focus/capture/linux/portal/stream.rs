//! 一路 PipeWire 画面流：专用线程跑 PipeWire 主循环（PipeWire 对象不能跨线程），只协商内存
//! 缓冲（MemFd / MemPtr，不接 DMA-BUF），每来一帧就覆盖成最新一帧；转 RGBA 推迟到取帧时做。

use std::os::fd::OwnedFd;
use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use pipewire as pw;
use pw::main_loop::MainLoopRc;
use pw::spa;
use pw::stream::StreamFlags;
use spa::pod::Pod;
use spa::utils::Direction;

use super::format::{self, PixelLayout};
use super::{params, PortalError};

mod callbacks;
use callbacks::{end, on_param, on_process, on_state, Negotiated};

const THREAD_NAME: &str = "focus-portal-pw";
const STREAM_NAME: &str = "stabledge-focus";
/// 等线程连上 PipeWire 的上限；本地 socket 正常是毫秒级，超时多半是那头卡死了。
const SETUP_TIMEOUT: Duration = Duration::from_secs(10);

/// 紧凑排列、尚未转换的最新一帧。
struct PackedFrame {
    layout: PixelLayout,
    width: u32,
    height: u32,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct Shared {
    frame: Option<PackedFrame>,
    /// 流结束的原因（出错、断开、核心连接断了）；有值以后线程已经或即将退出。
    ended: Option<String>,
    /// 最近一次协商或拷帧的问题（格式不认、给了 DMA-BUF、缓冲不够长）；拷到新帧后清掉。
    problem: Option<String>,
}

fn lock(shared: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 只记第一个原因：后面的多半是它引起的连锁反应。
fn mark_ended(shared: &Mutex<Shared>, reason: String) {
    let mut shared = lock(shared);
    if shared.ended.is_none() {
        shared.ended = Some(reason);
    }
}

/// 流线程的句柄；drop 时让主循环退出并等线程收尾。
pub(super) struct StreamHandle {
    shared: Arc<Mutex<Shared>>,
    quit: pw::channel::Sender<()>,
    thread: Option<JoinHandle<()>>,
}

impl StreamHandle {
    /// 已经有帧，或者流已经结束（不用再等了）。
    pub(super) fn settled(&self) -> bool {
        let shared = lock(&self.shared);
        shared.frame.is_some() || shared.ended.is_some()
    }

    /// 最新一帧的 RGBA 拷贝；不等新帧（画面没变时合成器不发帧，旧帧就是当前画面）。
    pub(super) fn latest(&self) -> Result<image::RgbaImage, PortalError> {
        let shared = lock(&self.shared);
        if let Some(reason) = &shared.ended {
            tracing::info!(%reason, "focus portal: stream ended");
            return Err(PortalError::StreamEnded);
        }
        match &shared.frame {
            Some(f) => format::to_rgba(f.layout, f.width, f.height, &f.bytes)
                .ok_or_else(|| PortalError::Stream("packed frame length mismatch".to_owned())),
            None => Err(shared
                .problem
                .clone()
                .map_or(PortalError::NoFrameYet, PortalError::Negotiation)),
        }
    }
}

impl Drop for StreamHandle {
    fn drop(&mut self) {
        // 主循环已经自己退出时接收端没了，发送失败无妨。
        let _ = self.quit.send(());
        if let Some(thread) = self.thread.take() {
            if thread.join().is_err() {
                tracing::warn!("focus portal: stream thread panicked");
            }
        }
    }
}

/// 开线程连上 portal 给的 PipeWire fd 并接到 `node_id`；连上（或失败）后才返回。
pub(super) fn spawn(remote: OwnedFd, node_id: u32) -> Result<StreamHandle, PortalError> {
    let shared = Arc::new(Mutex::new(Shared::default()));
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (quit_tx, quit_rx) = pw::channel::channel::<()>();
    let thread_shared = Arc::clone(&shared);
    let thread = std::thread::Builder::new()
        .name(THREAD_NAME.to_owned())
        .spawn(move || {
            if let Err(reason) = run(remote, node_id, &thread_shared, quit_rx, &ready_tx) {
                mark_ended(&thread_shared, reason.clone());
                let _ = ready_tx.send(Err(reason));
            }
        })
        .map_err(|e| PortalError::Stream(format!("spawn stream thread: {e}")))?;
    let mut handle = StreamHandle {
        shared,
        quit: quit_tx,
        thread: Some(thread),
    };
    match ready_rx.recv_timeout(SETUP_TIMEOUT) {
        Ok(Ok(())) => Ok(handle),
        Ok(Err(reason)) => Err(PortalError::Stream(reason)),
        // 出错路径都会先报原因；什么都没报就断开，只可能是线程 panic 了。
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(stream_error("thread exited early")),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            // 线程卡在连接里，join 会把调用方一起卡住；放它自己退出（quit 消息已排队）。
            handle.thread = None;
            Err(stream_error("timed out connecting to PipeWire"))
        }
    }
}

fn stream_error(why: &str) -> PortalError {
    PortalError::Stream(why.to_owned())
}

fn context(what: &'static str) -> impl Fn(pw::Error) -> String {
    move |e| format!("{what}: {e}")
}

fn run(
    remote: OwnedFd,
    node_id: u32,
    shared: &Arc<Mutex<Shared>>,
    quit: pw::channel::Receiver<()>,
    ready: &mpsc::Sender<Result<(), String>>,
) -> Result<(), String> {
    pw::init();
    let mainloop = MainLoopRc::new(None).map_err(context("main loop"))?;
    let pw_context = pw::context::ContextRc::new(&mainloop, None).map_err(context("context"))?;
    let core = pw_context
        .connect_fd_rc(remote, None)
        .map_err(context("connect portal fd"))?;

    let quit_loop = mainloop.clone();
    let _quit = quit.attach(mainloop.loop_(), move |()| quit_loop.quit());

    let core_shared = Arc::clone(shared);
    let core_loop = mainloop.clone();
    let _core_listener = core
        .add_listener_local()
        .error(move |id, _seq, res, message| {
            // 只有核心对象自己的错（多半是 portal 那头关了连接）才算流没了。
            if id == pw::core::PW_ID_CORE {
                end(
                    &core_shared,
                    &core_loop,
                    format!("pipewire core error {res}: {message}"),
                );
            }
        })
        .register();

    let stream = pw::stream::StreamBox::new(
        &core,
        STREAM_NAME,
        pw::properties::properties! {
            *pw::keys::MEDIA_TYPE => "Video",
            *pw::keys::MEDIA_CATEGORY => "Capture",
            *pw::keys::MEDIA_ROLE => "Screen",
        },
    )
    .map_err(context("create stream"))?;

    let state_shared = Arc::clone(shared);
    let state_loop = mainloop.clone();
    let param_shared = Arc::clone(shared);
    let process_shared = Arc::clone(shared);
    let _listener = stream
        .add_local_listener_with_user_data(None::<Negotiated>)
        .state_changed(move |_, _, old, new| on_state(&state_shared, &state_loop, &old, new))
        .param_changed(move |stream, negotiated, id, param| {
            on_param(stream, negotiated, id, param, &param_shared);
        })
        .process(move |stream, negotiated| {
            on_process(stream, negotiated.as_ref(), &process_shared);
        })
        .register()
        .map_err(context("register stream listener"))?;

    let format_bytes = params::enum_format()?;
    let format_pod = Pod::from_bytes(&format_bytes).ok_or_else(|| "EnumFormat pod".to_owned())?;
    // 节点没了以后不让会话管理器把我们改接到别的视频源上。
    let flags = StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::DONT_RECONNECT;
    stream
        .connect(Direction::Input, Some(node_id), flags, &mut [format_pod])
        .map_err(context("connect stream"))?;

    let _ = ready.send(Ok(()));
    mainloop.run();
    Ok(())
}
