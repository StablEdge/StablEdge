//! 看门进程这一侧：记下宿主登记的进程，宿主那一端一关就把它们结束。

use std::io::{self, BufRead};
use std::os::fd::OwnedFd;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use super::{procfs, sys, Registration, LINE_END};

const EXIT_HOST_GONE: i32 = 0;
const EXIT_CANNOT_START: i32 = 1;
const READER_THREAD_NAME: &str = "host-link";
/// 没有新登记时，隔这么久清一次已经结束的登记项，不让表一直变长。
const SWEEP_INTERVAL: Duration = Duration::from_secs(30);
/// 结束一个会话时最多扫几遍 `/proc`。扫的过程中会话里可能又起了新进程，所以扫到没有
/// 活着的成员为止；设上限是为了不被一直在起进程的程序拖住。
const SESSION_SCAN_LIMIT: usize = 8;

struct Entry {
    pid: i32,
    process: OwnedFd,
    /// 登记时它是不是自己那个进程组的组长。不是的话只结束它本身：按组结束会波及
    /// 它所在的组，那可能就是宿主的组。
    leads_group: bool,
    /// 登记时它是不是一个会话的首进程（终端里的 shell 就是）。交互式 shell 给每个作业
    /// 单独建进程组，按组结束只能结束 shell 本身，所以这种要连会话里其他组一起结束。
    leads_session: bool,
}

/// 是不是一个「别人的」会话的首进程。看门进程自己所在的会话也就是宿主的会话（用户的
/// 整个桌面会话可能都在里面），绝不能算；读不出自己的会话号时一律不算。
pub(super) fn leads_foreign_session(
    pid: i32,
    session: Option<i32>,
    own_session: Option<i32>,
) -> bool {
    session == Some(pid) && own_session.is_some_and(|own| own != pid)
}

/// 结束会话里还活着的进程。自己调 `setsid` 另立了会话的不在里面，带不走。
fn kill_session(session: i32) {
    for _ in 0..SESSION_SCAN_LIMIT {
        let members = procfs::session_members(session);
        if members.is_empty() {
            return;
        }
        for member in members {
            // 先拿住进程再核对一次会话号：扫描和发信号之间它可能已经退出、号换了人。
            let Ok(process) = sys::open_process(member) else {
                continue;
            };
            if procfs::session_of(member) == Some(session) {
                let _ = sys::kill_process(&process);
            }
        }
    }
}

impl Entry {
    /// 已经没有东西可结束了。
    fn finished(&self) -> bool {
        if sys::still_holds_pid(&self.process) {
            return false;
        }
        // 组长已被回收。这个号又有进程在用，说明号被复用了：组里、会话里只要还有成员，
        // 内核就不会把这个号发出去，所以原来的组和会话一定已经空了。
        if !self.leads_group || sys::pid_in_use(self.pid) {
            return true;
        }
        if sys::group_has_members(self.pid) {
            return false;
        }
        !self.leads_session || procfs::session_members(self.pid).is_empty()
    }

    fn terminate(&self) {
        let holds_pid = sys::still_holds_pid(&self.process);
        if !self.leads_group {
            if holds_pid {
                // 进程可能刚好在这一瞬间退出，失败不用管。
                let _ = sys::kill_process(&self.process);
            }
            return;
        }
        // 组长还占着号：号不可能被复用，按组结束。
        // 组长已被回收、号也没人用：组里可能还留着它起的后台进程，按组结束。
        // 组长已被回收、号却有人用：号被复用了，那是不相干的进程，不动。
        if holds_pid || !sys::pid_in_use(self.pid) {
            let _ = sys::kill_group(self.pid);
            if self.leads_session {
                kill_session(self.pid);
            }
        }
    }
}

pub(super) struct Guard {
    host_pid: i32,
    own_pid: i32,
    own_session: Option<i32>,
    entries: Vec<Entry>,
}

impl Guard {
    pub(super) fn new(host_pid: i32) -> Self {
        let own_pid = i32::try_from(std::process::id()).unwrap_or(host_pid);
        Self {
            host_pid,
            own_pid,
            own_session: procfs::session_of(own_pid),
            entries: Vec::new(),
        }
    }

    pub(super) fn register(&mut self, registration: Registration) {
        self.sweep();
        let pid = registration.pid;
        if pid == self.host_pid || pid == self.own_pid {
            return;
        }
        let Ok(process) = sys::open_process(pid) else {
            return;
        };
        let leads_group = sys::leads_own_group(pid);
        let leads_session =
            leads_group && leads_foreign_session(pid, procfs::session_of(pid), self.own_session);
        // 启动时刻放在最后核对：对得上，说明前两步按进程号拿到的都是宿主登记的那个
        // 进程；对不上，说明登记送到之前它已经退出、号换了人，这条作废。
        if !registration.is_current() {
            return;
        }
        self.entries.push(Entry {
            pid,
            process,
            leads_group,
            leads_session,
        });
    }

    pub(super) fn sweep(&mut self) {
        self.entries.retain(|entry| !entry.finished());
    }

    pub(super) fn terminate_all(&self) {
        for entry in &self.entries {
            entry.terminate();
        }
    }

    #[cfg(test)]
    pub(super) fn tracked(&self) -> usize {
        self.entries.len()
    }
}

/// 把宿主发来的内容按行读出来。返回即表示宿主那一端关了（或连接出了错）。
/// 不按 UTF-8 解析整条流：收到乱码只作废那一行，不能当成「宿主没了」。
pub(super) fn forward_lines(source: impl BufRead, lines: &mpsc::Sender<String>) {
    let mut source = source;
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match source.read_until(LINE_END as u8, &mut raw) {
            Ok(0) => return,
            Ok(_) => {
                if lines
                    .send(String::from_utf8_lossy(&raw).into_owned())
                    .is_err()
                {
                    return;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

pub(super) fn run() -> i32 {
    sys::ignore_termination_signals();
    let mut guard = Guard::new(sys::parent_pid());
    let (lines, inbox) = mpsc::channel();
    let reader = thread::Builder::new()
        .name(READER_THREAD_NAME.to_owned())
        .spawn(move || forward_lines(io::stdin().lock(), &lines));
    if reader.is_err() {
        // 什么都还没登记，直接退出；宿主下次登记时会发现连接断了。
        return EXIT_CANNOT_START;
    }
    loop {
        match inbox.recv_timeout(SWEEP_INTERVAL) {
            Ok(line) => {
                if let Some(registration) = Registration::parse(&line) {
                    guard.register(registration);
                }
            }
            Err(RecvTimeoutError::Timeout) => guard.sweep(),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    guard.terminate_all();
    EXIT_HOST_GONE
}
