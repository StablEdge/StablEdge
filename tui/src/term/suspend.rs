//! 在同一个终端前台跑一个子进程：先停读输入的线程（不然子进程的按键会被 TUI 抢走）→ 退出全屏 →
//! 前台等子进程退出 → 回全屏 → 恢复读输入（[`foreground`]）。整屏重画由调用方做。两处共用这一套：
//! 外部编辑器（`external_editor::edit`）与 CLI 终端类登录（支6b C10，[`Suspended`]）；读键循环里只有一个停读判断
//! （`parked`）。
//!
//! Ctrl+C：退出全屏后 raw 模式关了，Ctrl+C 是发给整个控制台进程组的信号。这里不吞也不加依赖，
//! 只在子进程前后调注入进来的 [`CtrlCGuard`]（默认 [`PassThrough`] 什么都不做）。**已知问题**：
//! 用默认实现时，子进程期间按 Ctrl+C 会连 TUI 一起退出；内嵌模式下宿主的信号处理还会关停宿主。
//! 内嵌宿主要在启动时用 [`set_ctrl_c_guard`] 传一个实现：`begin` 打开「子进程期间 Ctrl+C 只交给
//! 子进程、不关停宿主」的开关，`end` 关掉。独立客户端的平台实现另定。

use std::io::{self, Write};
use std::process::{Command, ExitStatus};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// 读输入的线程停着时多久看一眼还停不停。
const PARK_TICK: Duration = Duration::from_millis(20);
/// 最多等读输入的线程这么久（它可能正卡在一次 250ms 的 poll 里）；等不到也照跑。
const PARK_WAIT: Duration = Duration::from_secs(1);

/// 读输入线程的暂停闸：`pause` 把 `epoch` 加一并合上闸，线程看到闸合着就把这一轮的 `epoch`
/// 记进 `parked_at`、不再读输入；`pause` 等到 `parked_at` 追上自己那一轮才返回。
struct Gate {
    epoch: AtomicU64,
    paused: AtomicBool,
    parked_at: AtomicU64,
}

impl Gate {
    const fn new() -> Self {
        Self {
            epoch: AtomicU64::new(0),
            paused: AtomicBool::new(false),
            parked_at: AtomicU64::new(0),
        }
    }

    /// 读输入的线程每圈先调：闸合着就歇一下并返回 true（这一圈不读）。
    fn parked(&self) -> bool {
        if !self.paused.load(Ordering::SeqCst) {
            return false;
        }
        self.parked_at
            .store(self.epoch.load(Ordering::SeqCst), Ordering::SeqCst);
        std::thread::sleep(PARK_TICK);
        true
    }

    /// 合上闸，最多等 `wait` 让读输入的线程停下；放掉返回值就打开。
    fn pause(&self, wait: Duration) -> InputPause<'_> {
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        self.paused.store(true, Ordering::SeqCst);
        let until = Instant::now() + wait;
        while self.parked_at.load(Ordering::SeqCst) != epoch && Instant::now() < until {
            std::thread::sleep(PARK_TICK);
        }
        InputPause { gate: self }
    }
}

/// 读输入暂停中；放掉（含 panic 展开）就恢复。
struct InputPause<'a> {
    gate: &'a Gate,
}

impl Drop for InputPause<'_> {
    fn drop(&mut self) {
        self.gate.paused.store(false, Ordering::SeqCst);
    }
}

static INPUT: Gate = Gate::new();

/// 给 `spawn_input` 用：现在要不要停读输入。
pub(super) fn parked() -> bool {
    INPUT.parked()
}

/// 子进程期间怎么处理 Ctrl+C。`begin` 在子进程起来之前调，`end` 在它退出之后调（panic 时也调）。
pub trait CtrlCGuard: Send + Sync {
    fn begin(&self);
    fn end(&self);
}

/// 默认：什么都不吞（见模块说明里的已知问题）。
pub struct PassThrough;

impl CtrlCGuard for PassThrough {
    fn begin(&self) {}
    fn end(&self) {}
}

static GUARD: OnceLock<Box<dyn CtrlCGuard>> = OnceLock::new();

/// 注入点：内嵌宿主（或独立客户端的启动代码）在进 TUI 之前传一次；已经设过时返回 false。
pub fn set_ctrl_c_guard(guard: Box<dyn CtrlCGuard>) -> bool {
    GUARD.set(guard).is_ok()
}

fn guard() -> &'static dyn CtrlCGuard {
    match GUARD.get() {
        Some(guard) => guard.as_ref(),
        None => &PassThrough,
    }
}

/// `begin` 过的 [`CtrlCGuard`]；放掉（含 panic 展开）就 `end`。
pub struct CtrlCHold<'a>(&'a dyn CtrlCGuard);

impl<'a> CtrlCHold<'a> {
    pub fn with(guard: &'a dyn CtrlCGuard) -> Self {
        guard.begin();
        Self(guard)
    }
}

impl Drop for CtrlCHold<'_> {
    fn drop(&mut self) {
        self.0.end();
    }
}

/// 停读输入 → 退出全屏 → 前台跑 `run`（期间按 [`CtrlCGuard`] 处理 Ctrl+C）→ 回全屏（`with_mouse` 同进 TUI
/// 时）→ 恢复读输入。返回 `run` 的结果和回全屏的结果，由调用方决定哪个要紧；整屏重画也由调用方做。
pub fn foreground<T>(with_mouse: bool, run: impl FnOnce() -> T) -> (T, io::Result<()>) {
    let _input = INPUT.pause(PARK_WAIT);
    super::restore();
    let result = {
        let _hold = CtrlCHold::with(guard());
        run()
    };
    (result, super::screen_on(with_mouse))
}

/// 在前台跑一个命令；单测打桩，不起真进程。
pub trait Foreground {
    fn run(&mut self, cmd: &mut Command) -> io::Result<ExitStatus>;
}

/// 真跑：暂停界面、前台等子进程、回全屏。
pub struct Suspended {
    /// 回全屏时开不开鼠标上报（同进 TUI 时）。
    pub with_mouse: bool,
    /// 退出全屏后先打的一行（「正在运行登录命令……」）。
    pub banner: String,
}

impl Foreground for Suspended {
    fn run(&mut self, cmd: &mut Command) -> io::Result<ExitStatus> {
        let banner = &self.banner;
        let (status, screen) = foreground(self.with_mouse, || {
            let _ = writeln!(io::stdout(), "{banner}");
            cmd.status()
        });
        // 回不了全屏比子进程失败更要紧：先报它。
        screen.and(status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    #[derive(Default)]
    struct Count {
        begun: AtomicUsize,
        ended: AtomicUsize,
    }

    impl CtrlCGuard for Count {
        fn begin(&self) {
            self.begun.fetch_add(1, Ordering::SeqCst);
        }
        fn end(&self) {
            self.ended.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn hold_begins_and_ends_once() {
        let count = Count::default();
        {
            let _hold = CtrlCHold::with(&count);
            assert_eq!(count.begun.load(Ordering::SeqCst), 1);
            assert_eq!(count.ended.load(Ordering::SeqCst), 0);
        }
        assert_eq!(count.ended.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn hold_ends_on_panic() {
        let count = Count::default();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _hold = CtrlCHold::with(&count);
            panic!("child blew up");
        }));
        assert!(result.is_err());
        assert_eq!(count.begun.load(Ordering::SeqCst), 1);
        assert_eq!(count.ended.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn default_guard_swallows_nothing() {
        let _hold = CtrlCHold::with(&PassThrough);
    }

    #[test]
    fn pause_waits_for_the_reader_and_reopens() {
        let gate = Arc::new(Gate::new());
        let stop = Arc::new(AtomicBool::new(false));
        let reads = Arc::new(AtomicUsize::new(0));
        let reader = {
            let (gate, stop, reads) = (gate.clone(), stop.clone(), reads.clone());
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    if gate.parked() {
                        continue;
                    }
                    reads.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(PARK_TICK / 4);
                }
            })
        };
        {
            let _pause = gate.pause(PARK_WAIT * 5);
            assert_eq!(
                gate.parked_at.load(Ordering::SeqCst),
                gate.epoch.load(Ordering::SeqCst)
            );
            let before = reads.load(Ordering::SeqCst);
            std::thread::sleep(PARK_TICK * 3);
            assert_eq!(reads.load(Ordering::SeqCst), before, "reader kept reading");
        }
        assert!(!gate.paused.load(Ordering::SeqCst));
        let after = reads.load(Ordering::SeqCst);
        std::thread::sleep(PARK_TICK * 3);
        assert!(
            reads.load(Ordering::SeqCst) > after,
            "reader did not resume"
        );
        stop.store(true, Ordering::SeqCst);
        reader.join().unwrap();
    }

    /// 原 `external_editor` 的停读测试（合并后改测同一个闸）：只在闸合着时停，打开后立刻照读。
    #[test]
    fn reader_parks_only_while_paused() {
        let gate = Gate::new();
        assert!(!gate.parked());
        let pause = gate.pause(Duration::ZERO);
        assert!(gate.parked());
        assert_eq!(
            gate.parked_at.load(Ordering::SeqCst),
            gate.epoch.load(Ordering::SeqCst)
        );
        drop(pause);
        assert!(!gate.parked());
    }

    #[test]
    fn pause_gives_up_without_a_reader() {
        let gate = Gate::new();
        let started = Instant::now();
        drop(gate.pause(PARK_TICK * 2));
        assert!(started.elapsed() >= PARK_TICK * 2);
        assert!(!gate.paused.load(Ordering::SeqCst));
    }
}
