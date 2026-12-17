//! `shared_chrome.rs` 里不启动浏览器就能测的部分。真正启动、复用、被用户关掉后重新启动这几步
//! 要带窗口的 Chrome，这里测不到，在虚拟机实测里看。

use super::*;
use std::path::PathBuf;

const BUSY_EXIT: u32 = 21;
const CRASH_EXIT: u32 = 139;
const LOCATE_FAILED: &str = "[TEST] no chrome here";
const STARTUP_SECS: u64 = 10;

fn failure(exit_code: Option<u32>, message: &str) -> LaunchFailure {
    LaunchFailure::pipe_closed(exit_code, message.to_string())
}

#[test]
fn the_initial_blank_page_is_found_among_the_targets() {
    let targets = json!({ "targetInfos": [
        { "targetId": "W", "type": "service_worker", "url": "about:blank" },
        { "targetId": "N", "type": "page", "url": "chrome://newtab/" },
        { "targetId": "B", "type": "page", "url": "about:blank" },
    ]});
    assert_eq!(blank_page_target(&targets).as_deref(), Some("B"));
}

#[test]
fn no_blank_page_means_nothing_to_close() {
    let restored = json!({ "targetInfos": [
        { "targetId": "N", "type": "page", "url": "https://example.com/" },
    ]});
    assert_eq!(blank_page_target(&restored), None);
    assert_eq!(blank_page_target(&json!({})), None);
    assert_eq!(blank_page_target(&json!({ "targetInfos": "oops" })), None);
}

/// 目录被占：换成带稳定码的工具错误，话里说清是哪个窗口、怎么办，不带本机路径和原始输出。
#[test]
fn a_busy_profile_becomes_a_tool_error_that_says_what_to_do() {
    let raw = "exit 21 /home/someone/.config/app/agent_browser/shared/chrome";
    let error = start_error(failure(Some(BUSY_EXIT), raw));
    let AgentBrowserError::Unsupported(message) = error else {
        panic!("expected a tool error, got {error:?}");
    };
    assert!(message.starts_with(&format!("[{CODE_PROFILE_BUSY}] ")));
    assert!(message.contains("本应用上一次打开的那个 Chrome 窗口"));
    assert!(message.contains("关掉"));
    assert!(!message.contains("/home/"));
}

#[test]
fn other_start_failures_pass_through_unchanged() {
    for exit_code in [Some(CRASH_EXIT), None] {
        let error = start_error(failure(exit_code, "boom"));
        assert!(matches!(error, AgentBrowserError::Internal(ref m) if m == "boom"));
    }
    let timeout = start_error(LaunchFailure::Timeout(STARTUP_SECS));
    assert!(matches!(timeout, AgentBrowserError::Timeout(STARTUP_SECS)));
}

/// 找不到浏览器时原样报查找给的错误，不留下半开的记录；之后关停也不出错。
#[tokio::test]
async fn a_failed_lookup_is_reported_and_leaves_nothing_running() {
    let chrome = SharedChrome::new(
        ExeSource::lazy(Arc::new(|| -> BackendResult<PathBuf> {
            Err(AgentBrowserError::Unsupported(LOCATE_FAILED.to_string()))
        })),
        Arc::new(|| PathBuf::from("never-created")),
    );
    for _ in 0..2 {
        let error = chrome.open_tab("https://example.com/").await.unwrap_err();
        assert_eq!(error.to_string(), LOCATE_FAILED);
    }
    assert!(chrome.running.lock().await.is_none());
    chrome.shutdown().await;
    assert!(!PathBuf::from("never-created").exists());
}

/// 应用退出时的限时关法（`shutdown_within`）。要一个真进程来当「请不动」的浏览器，这里用的不是
/// Chrome，是一个只会睡觉的进程；连接是下面那个不应答的假连接。
#[cfg(target_os = "linux")]
mod exit_budget {
    use super::*;
    use crate::agent_browser::edge::transport::{CdpTransport, TransportChannels};
    use crate::process::host_job::OWN_PROCESS_GROUP;
    use std::os::unix::process::CommandExt;
    use std::process::Command;
    use tokio::sync::mpsc;

    const BUDGET: Duration = Duration::from_millis(300);
    /// 用不完的时限：测「它自己退了就不再等」。
    const LONG_BUDGET: Duration = Duration::from_secs(30);
    /// 断言用的宽限：比 [`BUDGET`] 宽得多（机器忙时也够），又明显短于不限时那条路的 3 加 5 秒。
    const WELL_WITHIN: Duration = Duration::from_secs(2);
    const GONE_POLL: Duration = Duration::from_millis(20);
    const STAYS_UNTIL_KILLED: (&str, &[&str]) = ("sleep", &["30"]);
    const EXITS_AT_ONCE: (&str, &[&str]) = ("true", &[]);

    /// 发出去的没人答的连接。
    struct Silent(TransportChannels);

    impl CdpTransport for Silent {
        fn open(self) -> TransportChannels {
            self.0
        }
    }

    /// 连接的另一头。测试要一直拿着它：丢掉以后连接就成了「已断开」，请求会立刻失败，
    /// 那样测到的就不是「等不到应答」了。
    struct OtherEnd {
        _sent: mpsc::UnboundedReceiver<String>,
        _replies: mpsc::UnboundedSender<String>,
    }

    fn silent() -> (Silent, OtherEnd) {
        let (sent_tx, sent_rx) = mpsc::unbounded_channel();
        let (replies_tx, replies_rx) = mpsc::unbounded_channel();
        let channels = TransportChannels {
            outgoing: sent_tx,
            incoming: replies_rx,
        };
        let other_end = OtherEnd {
            _sent: sent_rx,
            _replies: replies_tx,
        };
        (Silent(channels), other_end)
    }

    /// 起一个自立进程组的进程，当成浏览器进程接管。
    fn browser_stand_in((program, args): (&str, &[&str])) -> EdgeProcess {
        let child = Command::new(program)
            .args(args)
            .process_group(OWN_PROCESS_GROUP)
            .spawn()
            .expect("spawn the stand-in process");
        EdgeProcess::adopt_for_test(child)
    }

    /// 一个已经「开着」的专用 Chrome：进程是 `process`，连接不应答。
    async fn chrome_running(process: EdgeProcess) -> (SharedChrome, OtherEnd) {
        let chrome = SharedChrome::new(
            PathBuf::from("never-started-browser"),
            Arc::new(|| PathBuf::from("never-used-profile")),
        );
        let (transport, other_end) = silent();
        *chrome.running.lock().await = Some(Running {
            process,
            cdp: Arc::new(CdpClient::new(transport)),
            blank_target: None,
        });
        (chrome, other_end)
    }

    fn proc_entry(pid: u32) -> PathBuf {
        PathBuf::from(format!("/proc/{pid}"))
    }

    /// 进程被结束并回收以后 `/proc` 下就没有它了。回收在看门线程里做，所以要等一小会儿。
    async fn gone(pid: u32) -> bool {
        let deadline = Instant::now() + WELL_WITHIN;
        while proc_entry(pid).exists() {
            if Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(GONE_POLL).await;
        }
        true
    }

    /// 最常见的坏情形：锁空着，进程活着，请它关却等不到应答。时限一到就返回，并且它被结束了。
    #[tokio::test]
    async fn a_chrome_that_does_not_answer_is_killed_when_the_budget_runs_out() {
        let process = browser_stand_in(STAYS_UNTIL_KILLED);
        let pid = process.pid;
        let (chrome, _other_end) = chrome_running(process).await;
        let started = Instant::now();
        chrome.shutdown_within(BUDGET).await;
        let took = started.elapsed();
        assert!(took >= BUDGET, "gave up early: {took:?}");
        assert!(took < WELL_WITHIN, "took {took:?}");
        assert!(chrome.running.lock().await.is_none());
        assert!(gone(pid).await, "process {pid} is still there");
    }

    /// 它自己退了（连接也跟着断了）：一退就返回，不把时限等满。
    #[tokio::test]
    async fn a_chrome_that_exits_on_its_own_does_not_use_up_the_budget() {
        let process = browser_stand_in(EXITS_AT_ONCE);
        let pid = process.pid;
        let (chrome, other_end) = chrome_running(process).await;
        drop(other_end);
        let started = Instant::now();
        chrome.shutdown_within(LONG_BUDGET).await;
        let took = started.elapsed();
        assert!(took < WELL_WITHIN, "took {took:?}");
        assert!(chrome.running.lock().await.is_none());
        assert!(gone(pid).await, "process {pid} is still there");
    }

    /// 锁被别人拿着（`open_tab` 正在启动或开标签）：时限一到就返回，里面那个进程不去动它。
    #[tokio::test]
    async fn a_chrome_whose_lock_is_held_is_left_alone() {
        let process = browser_stand_in(STAYS_UNTIL_KILLED);
        let (chrome, _other_end) = chrome_running(process).await;
        let mut held = chrome.running.lock().await;
        let started = Instant::now();
        chrome.shutdown_within(BUDGET).await;
        let took = started.elapsed();
        assert!(took >= BUDGET, "gave up early: {took:?}");
        assert!(took < WELL_WITHIN, "took {took:?}");
        let running = held.as_mut().expect("still in the slot");
        assert!(running.process.is_alive());
        // 测试结束时 `chrome` 被丢弃，进程跟着按组结束，不会留下。
    }
}
