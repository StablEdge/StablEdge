//! Linux：宿主收到终止信号（TERM / INT / HUP）时，走和点窗口右上角的叉同一条退出路。
//!
//! 不接的话，这三个信号按系统默认直接结束进程：`RunEvent::Exit` 里的收尾（停 sidecar、关专用
//! Chrome、停插件和终端）一行都不跑，sidecar 的解包目录 `/tmp/_MEI…`（一百多兆）留在盘上。
//! 注销桌面、关机、`systemctl --user stop`、按 PID 停宿主，发的都是 TERM。
//!
//! 做法：[`install`] 在启动时挂一个后台任务等这三个信号，收到第一个就调 [`exit_with`]——退出
//! 应用的唯一入口，点叉、托盘「退出」走的也是它。之后再来的信号只记日志：收尾已经在跑，再请求
//! 一次没有用；收尾卡住时仍可以发 KILL。
//!
//! 退出原因记 [`ExitReason::Normal`]：不是用户在界面上选的退出，所以「退出时安装更新」
//! （`update_exit_install`，只认用户退出）不会因为关机、注销而动。
//!
//! 监听用 tokio 的信号流。某个信号一旦装上监听，它在本进程里就不再有默认动作（进程不会被它
//! 直接结束），所以后台任务在进程存活期间一直收着；装不上的那个保持系统默认，只记一行警告。
//! 启动时已经被设成忽略的信号不接（`nohup`、非交互 shell 放后台的命令就是这样起的，接了会把
//! 忽略顶掉），只记一行日志。
//! 子进程不受影响：`exec` 之后信号处理恢复默认。看门进程（`host_watchdog`）不进这里，它自己
//! 忽略这几个信号。

use crate::commands::window_close_policy::exit_with;
use crate::crash::ExitReason;
use tokio::signal::unix::{signal, SignalKind};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

const LOG_TARGET: &str = "stabledge::exit_signals";
/// 信号引起的退出记成这个原因（理由见文件头）。
const SIGNAL_EXIT_REASON: ExitReason = ExitReason::Normal;

/// 要接的终止信号。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExitSignal {
    Terminate,
    Interrupt,
    Hangup,
}

impl ExitSignal {
    const ALL: [Self; 3] = [Self::Terminate, Self::Interrupt, Self::Hangup];

    fn kind(self) -> SignalKind {
        match self {
            Self::Terminate => SignalKind::terminate(),
            Self::Interrupt => SignalKind::interrupt(),
            Self::Hangup => SignalKind::hangup(),
        }
    }

    /// 日志里用的名字。
    fn name(self) -> &'static str {
        match self {
            Self::Terminate => "SIGTERM",
            Self::Interrupt => "SIGINT",
            Self::Hangup => "SIGHUP",
        }
    }
}

/// 收到一个信号后做什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    /// 第一个：请求退出。
    RequestExit,
    /// 已经请求过：只记日志。
    AlreadyExiting,
}

fn step_for(exit_requested: bool) -> Step {
    if exit_requested {
        Step::AlreadyExiting
    } else {
        Step::RequestExit
    }
}

/// 启动时对一个信号怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Plan {
    /// 装监听。
    Listen,
    /// 拉起我们的一方让我们忽略它（`nohup`、非交互 shell 的后台命令）：保持忽略，不接。
    KeepIgnored,
}

fn plan_for(inherited_ignore: bool) -> Plan {
    if inherited_ignore {
        Plan::KeepIgnored
    } else {
        Plan::Listen
    }
}

/// 这个信号现在的处置是不是「忽略」。只读不改；读不出来时当作不是。
fn is_ignored(signum: libc::c_int) -> bool {
    // SAFETY: 全零是 `libc::sigaction` 这个纯数据结构的合法值。
    let mut current: libc::sigaction = unsafe { std::mem::zeroed() };
    // SAFETY: 第二个参数传空指针时 `sigaction` 只查询、不改处置；`current` 是本函数的局部变量，
    // 调用期间一直有效。
    let rc = unsafe { libc::sigaction(signum, std::ptr::null(), &mut current) };
    rc == 0 && current.sa_sigaction == libc::SIG_IGN
}

/// 启动时调一次。之后宿主收到 TERM / INT / HUP 就按正常退出收尾。
pub(crate) fn install(app: &tauri::AppHandle) {
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        let (tx, mut rx) = unbounded_channel();
        for exit_signal in ExitSignal::ALL {
            let kind = exit_signal.kind();
            if plan_for(is_ignored(kind.as_raw_value())) == Plan::KeepIgnored {
                tracing::info!(
                    target: LOG_TARGET,
                    signal = exit_signal.name(),
                    "signal was ignored when we started (nohup or a background job); leaving it ignored"
                );
                continue;
            }
            if let Err(error) = watch(kind, exit_signal, tx.clone()) {
                tracing::warn!(
                    target: LOG_TARGET,
                    signal = exit_signal.name(),
                    %error,
                    "cannot listen for this signal; it keeps its default action"
                );
            }
        }
        // 只留各监听任务手里的发送端：一个都没装上时，下面的循环立刻结束。
        drop(tx);
        let mut exit_requested = false;
        while let Some(exit_signal) = rx.recv().await {
            match step_for(exit_requested) {
                Step::RequestExit => {
                    exit_requested = true;
                    tracing::info!(
                        target: LOG_TARGET,
                        signal = exit_signal.name(),
                        "termination signal received; exiting through the normal path"
                    );
                    exit_with(&app, SIGNAL_EXIT_REASON);
                }
                Step::AlreadyExiting => {
                    tracing::info!(
                        target: LOG_TARGET,
                        signal = exit_signal.name(),
                        "termination signal received again; exit is already in progress"
                    );
                }
            }
        }
    });
}

/// 给 `kind` 装上监听，每收到一次往 `tx` 里放一个 `tag`。要在 tokio 运行时里调（`signal` 的要求）。
fn watch(
    kind: SignalKind,
    tag: ExitSignal,
    tx: UnboundedSender<ExitSignal>,
) -> std::io::Result<()> {
    let mut stream = signal(kind)?;
    crate::runtime::spawn_background(async move {
        while stream.recv().await.is_some() {
            if tx.send(tag).is_err() {
                break;
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// 等监听任务把信号转过来的上限。
    const DELIVERY_TIMEOUT: Duration = Duration::from_secs(5);

    #[test]
    fn only_the_first_signal_requests_exit() {
        assert_eq!(step_for(false), Step::RequestExit);
        assert_eq!(step_for(true), Step::AlreadyExiting);
    }

    /// `nohup` 这类起法靠继承来的「忽略」活过终端关闭，接了就把它顶掉了。
    #[test]
    fn an_inherited_ignore_is_left_alone() {
        assert_eq!(plan_for(true), Plan::KeepIgnored);
        assert_eq!(plan_for(false), Plan::Listen);
    }

    #[test]
    fn terminate_interrupt_and_hangup_are_all_covered() {
        let names: Vec<&str> = ExitSignal::ALL.iter().map(|item| item.name()).collect();
        assert_eq!(names, ["SIGTERM", "SIGINT", "SIGHUP"]);
        let kinds: Vec<SignalKind> = ExitSignal::ALL.iter().map(|item| item.kind()).collect();
        assert_eq!(
            kinds,
            [
                SignalKind::terminate(),
                SignalKind::interrupt(),
                SignalKind::hangup()
            ]
        );
    }

    /// 关机、注销引起的退出不能被当成「用户退出」（那会触发退出时安装更新），也不能算异常结束。
    #[test]
    fn signal_exit_is_a_normal_exit_not_a_user_exit() {
        assert!(!matches!(
            SIGNAL_EXIT_REASON,
            ExitReason::UserExit | ExitReason::TrayExit
        ));
        assert!(!SIGNAL_EXIT_REASON.is_abnormal());
    }

    /// 真的发一个信号，看监听任务转不转过来。用 SIGUSR2：别处没有人用它，装上监听后测试进程
    /// 对 TERM / INT / HUP 的反应不变（装了监听的信号在本进程里不再有默认动作）。
    #[tokio::test]
    async fn a_raised_signal_reaches_the_channel() {
        let (tx, mut rx) = unbounded_channel();
        watch(SignalKind::user_defined2(), ExitSignal::Terminate, tx).expect("listen for SIGUSR2");
        // SAFETY: `raise` 只给当前线程发一个信号，没有内存方面的前提；上面已经装好监听，
        // 这个信号不会按默认动作结束测试进程。
        let raised = unsafe { libc::raise(libc::SIGUSR2) };
        assert_eq!(raised, 0, "raise(SIGUSR2) failed");
        let received = tokio::time::timeout(DELIVERY_TIMEOUT, rx.recv())
            .await
            .expect("the raised signal was not forwarded in time");
        assert_eq!(received, Some(ExitSignal::Terminate));
    }
}
