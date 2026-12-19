//! macOS：给主线程补唤醒，防止 WebKit 交给主线程的工作搁着没人做（保护清单 §77）。
//!
//! 现象（12-04 用户实测）：用户不碰键盘鼠标时，对话流光停住、流式内容不刷新，内置浏览器里的
//! 飞书登录页画不出来；一动鼠标立刻刷出一大段。同一时段宿主安全端口 2–8 秒不回、CPU 只有 0.5%。
//!
//! 证据（`sample` 抓卡住时的线程栈）：主线程停在 `-[NSApplication nextEventMatchingMask:…]` 的
//! `mach_msg` 里睡着；同时 2–4 个 tokio 工作线程停在
//! `tauri::ipc::protocol` → `-[WKURLSchemeTaskImpl didReceiveResponse:]` →
//! `WTF::callOnMainRunLoopAndWait`：WebKit 把回包排到主线程 RunLoop 并原地等它跑完，可主线程
//! 没被叫醒。网页图层提交（`RemoteLayerTreeDrawingAreaProxy::commitLayerTree`）走同一条
//! `WTF::RunLoop::performWork` 通道，所以页面也停在半截。输入事件把主线程唤醒、RunLoop
//! 转一圈后，积压的工作一次做完。WebKit 的唤醒为什么丢目前没有定论（进程不允许挂调试器）。
//!
//! 做法：后台线程每 [`TICK`] 往主队列投一个空任务（GCD 主队列由主线程 RunLoop 在 common modes
//! 下服务，等同于「动一下鼠标」让 RunLoop 转一圈，顺带执行 WebKit 已挂起的 source）；上一个还没
//! 被执行时不再追加，改为直接 `CFRunLoopWakeUp`。空任务被拖延超过 [`LATE_LOG`] 时写一行日志，
//! 用来判断主队列本身是否也叫不醒。
//!
//! 环境变量 `STABLEDGE_MAC_RUNLOOP_PUMP=0` 可关掉（对比实验用）。只在 macOS 编译。

use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Once};
use std::time::{Duration, Instant};

use dispatch2::DispatchQueue;

const LOG_TARGET: &str = "stabledge::runloop_pump";
/// 投递间隔：动画按 20fps 兜底，正常唤醒没丢时不影响帧率。
pub(crate) const TICK: Duration = Duration::from_millis(50);
/// 空任务被拖延超过它就记一行日志。
pub(crate) const LATE_LOG: Duration = Duration::from_millis(500);
/// 关掉补唤醒的环境变量。
pub(crate) const DISABLE_ENV: &str = "STABLEDGE_MAC_RUNLOOP_PUMP";

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRunLoopGetMain() -> *mut c_void;
    fn CFRunLoopWakeUp(run_loop: *mut c_void);
}

/// 环境变量取值是否表示关掉。
pub(crate) fn disabled_by_env(value: Option<&str>) -> bool {
    matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("0" | "false" | "off" | "no")
    )
}

/// 上一个空任务已投出多久仍未执行：`None` 表示没有积压。
pub(crate) fn pending_for(
    sent: u64,
    done: u64,
    sent_at: Instant,
    now: Instant,
) -> Option<Duration> {
    (done < sent).then(|| now.saturating_duration_since(sent_at))
}

/// 启动补唤醒线程（进程内只启动一次）。
pub(crate) fn start() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        if disabled_by_env(std::env::var(DISABLE_ENV).ok().as_deref()) {
            tracing::info!(target: LOG_TARGET, "main run loop pump disabled by env");
            return;
        }
        let spawned = std::thread::Builder::new()
            .name("runloop-pump".into())
            .spawn(run);
        if let Err(error) = spawned {
            tracing::warn!(target: LOG_TARGET, %error, "failed to spawn main run loop pump");
        }
    });
}

fn run() {
    let done = Arc::new(AtomicU64::new(0));
    let mut sent: u64 = 0;
    let mut sent_at = Instant::now();
    let mut late_logged = false;
    loop {
        std::thread::sleep(TICK);
        let now = Instant::now();
        let finished = done.load(Ordering::Acquire);
        match pending_for(sent, finished, sent_at, now) {
            Some(waited) => {
                // 上一个空任务还没被执行：不追加，直接敲一下主线程 RunLoop。
                // SAFETY: 两个 CoreFoundation 函数线程安全；主 RunLoop 在进程存活期内一直有效。
                unsafe { CFRunLoopWakeUp(CFRunLoopGetMain()) };
                if waited >= LATE_LOG && !late_logged {
                    late_logged = true;
                    tracing::warn!(
                        target: LOG_TARGET,
                        waited_ms = waited.as_millis() as u64,
                        "main queue ping still pending; main run loop not waking"
                    );
                }
            }
            None => {
                if late_logged {
                    late_logged = false;
                    tracing::info!(
                        target: LOG_TARGET,
                        waited_ms = now.saturating_duration_since(sent_at).as_millis() as u64,
                        "main queue ping recovered"
                    );
                }
                sent += 1;
                sent_at = now;
                let seq = sent;
                let done = Arc::clone(&done);
                DispatchQueue::main().exec_async(move || {
                    done.store(seq, Ordering::Release);
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_values_that_disable() {
        for value in ["0", "false", "OFF", " no "] {
            assert!(disabled_by_env(Some(value)), "{value}");
        }
        for value in ["1", "on", "", "yes"] {
            assert!(!disabled_by_env(Some(value)), "{value}");
        }
        assert!(!disabled_by_env(None));
    }

    #[test]
    fn pending_only_while_ping_not_run() {
        let t0 = Instant::now();
        let later = t0 + Duration::from_millis(700);
        assert_eq!(pending_for(3, 3, t0, later), None);
        assert_eq!(pending_for(0, 0, t0, later), None);
        assert_eq!(
            pending_for(4, 3, t0, later),
            Some(Duration::from_millis(700))
        );
    }
}
