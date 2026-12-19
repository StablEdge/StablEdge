//! 宿主这一侧：按需启动看门进程，把要管的进程登记给它。

use std::io::{self, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::{Registration, HOST_WATCHDOG_ARG, LINE_END};

/// 日志 code：看门进程起不来或连接断了，宿主崩溃时子进程可能残留。
const LOG_CODE_WATCHDOG_UNAVAILABLE: &str = "HOST_WATCHDOG_UNAVAILABLE";
/// 日志 code：这一个子进程没登记上。
const LOG_CODE_WATCHDOG_REGISTER_SKIPPED: &str = "HOST_WATCHDOG_REGISTER_SKIPPED";

/// 不按安装路径启动：升级包把磁盘上的程序换掉以后，按路径会拿到新版本或找不到文件，
/// 这个链接始终指向宿主正在运行的那一份。
const SELF_EXE: &str = "/proc/self/exe";
const ROOT_DIR: &str = "/";
/// 自立进程组：有人按组给宿主发信号时不会顺带打到看门进程。
const OWN_GROUP: i32 = 0;
/// 看门进程起不来时，隔这么久才再试，免得每启动一个子进程都白起一次。
const RESTART_BACKOFF: Duration = Duration::from_secs(30);
/// 起来不到这么久就断了，也按起不来算：多半是它一启动就出错退出，马上重起只会再来一遍。
const MIN_HEALTHY_UPTIME: Duration = Duration::from_secs(5);
const INITIAL_PRUNE_AT: usize = 64;

static CLIENT: Mutex<Client> = Mutex::new(Client::new());

/// 把一个刚启动的子进程登记给看门进程。失败只记日志，子进程照常运行。
pub(in crate::process) fn register(pid: Option<u32>, kind: &str) {
    // 测试程序不认看门进程的参数，拿它当看门进程只会立刻报错退出，每登记一次白起一个进程。
    // 看门逻辑由本模块的测试直接驱动 `Client`，从这里到真程序的那一段靠真程序实测。
    if cfg!(test) {
        return;
    }
    // 读不到启动时刻说明进程已经退出并被回收，没有东西要管。
    let Some(registration) = pid.and_then(Registration::of_process) else {
        return;
    };
    CLIENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .register(registration, kind, &watchdog_command);
}

fn watchdog_command() -> Command {
    let mut command = crate::process::no_window::std_command(SELF_EXE);
    if let Some(name) = std::env::args_os().next() {
        command.arg0(name);
    }
    command.arg(HOST_WATCHDOG_ARG).current_dir(ROOT_DIR);
    command
}

pub(super) enum SendOutcome {
    Sent,
    /// 这一条没送到，连接还在。
    Skipped(io::Error),
    /// 看门进程那一端已经关了。
    Broken(io::Error),
}

/// 和一个看门进程之间的连接。宿主这一端一关（包括宿主进程结束时由系统关闭），
/// 看门进程就动手。
pub(super) struct Link {
    stream: UnixStream,
    watchdog: Child,
    started: Instant,
    /// 上一条只写进去一半，下一条要先补一个换行把残行截断。
    torn: bool,
}

impl Link {
    /// 标准库建的套接字默认不被子进程继承。这一点不能改：别的子进程要是拿着宿主
    /// 这一端，宿主死后连接就不会断。
    pub(super) fn start(mut command: Command) -> io::Result<Self> {
        let (host_end, watchdog_end) = UnixStream::pair()?;
        // 看门进程万一卡住不读，登记宁可失败，也不能把宿主的线程堵住。
        host_end.set_nonblocking(true)?;
        command
            .stdin(Stdio::from(OwnedFd::from(watchdog_end)))
            // 不继承输出：宿主死后它不该还占着宿主的终端或日志管道。
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(OWN_GROUP);
        let watchdog = command.spawn()?;
        Ok(Self {
            stream: host_end,
            watchdog,
            started: Instant::now(),
            torn: false,
        })
    }

    /// 几条登记拼成一次写入：要么都送到，要么都没送到（写了一半的情况见 `torn`）。
    pub(super) fn send(&mut self, registrations: &[Registration]) -> SendOutcome {
        let mut message = String::new();
        if self.torn {
            message.push(LINE_END);
        }
        for registration in registrations {
            message.push_str(&registration.encode());
        }
        write_once(&mut self.stream, message.as_bytes(), &mut self.torn)
    }

    #[cfg(test)]
    pub(super) fn watchdog_mut(&mut self) -> &mut Child {
        &mut self.watchdog
    }

    /// 看门进程那一端是不是已经全部关掉了。它从不往回写：还开着时这里读不到东西，关掉后
    /// 读到结尾；它有没读走的登记就关的话，会先报一次连接被重置。后两种都算关了。
    #[cfg(test)]
    pub(super) fn peer_closed(&mut self) -> bool {
        use std::io::Read as _;
        match self.stream.read(&mut [0_u8; 1]) {
            Ok(read) => read == 0,
            Err(error) => !matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
            ),
        }
    }
}

/// 写错误里只有这几种说明看门进程那一端确实关了。
fn means_peer_closed(kind: io::ErrorKind) -> bool {
    matches!(
        kind,
        io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset | io::ErrorKind::NotConnected
    )
}

/// 写一次，没写完的部分不重试。
///
/// 只有对端确实关了才报 [`SendOutcome::Broken`]。别的写错误（内存紧张时的 `ENOBUFS`、
/// `ENOMEM` 等）出现时宿主和看门进程都还好好的：这时丢掉连接，看门进程会当成宿主没了，
/// 把登记过的进程全部结束。所以只丢这一条，连接留着。
pub(super) fn write_once(writer: &mut impl Write, bytes: &[u8], torn: &mut bool) -> SendOutcome {
    loop {
        // Rust 程序启动时已忽略 SIGPIPE，对端关闭时这里得到的是错误而不是信号。
        return match writer.write(bytes) {
            Ok(written) if written == bytes.len() => {
                *torn = false;
                SendOutcome::Sent
            }
            Ok(written) => {
                *torn |= written > 0;
                SendOutcome::Skipped(io::ErrorKind::WriteZero.into())
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if means_peer_closed(error.kind()) => SendOutcome::Broken(error),
            Err(error) => SendOutcome::Skipped(error),
        };
    }
}

pub(super) struct Client {
    link: Option<Link>,
    retry_after: Option<Instant>,
    /// 已经断开、还没回收到退出状态的看门进程，留着是为了不留僵尸进程。
    retired: Vec<Child>,
    /// 登记过、可能还活着的进程。看门进程重起后什么都不知道，要靠这份表重新登记。
    remembered: Vec<Registration>,
    /// `remembered` 攒到这么多条就清一次已经结束的。
    prune_at: usize,
    min_uptime: Duration,
}

impl Client {
    pub(super) const fn new() -> Self {
        Self {
            link: None,
            retry_after: None,
            retired: Vec::new(),
            remembered: Vec::new(),
            prune_at: INITIAL_PRUNE_AT,
            min_uptime: MIN_HEALTHY_UPTIME,
        }
    }

    /// 测试里要「杀掉看门进程后马上重起」，等不了 [`MIN_HEALTHY_UPTIME`]。
    #[cfg(test)]
    pub(super) fn restarting_at_once() -> Self {
        Self {
            min_uptime: Duration::ZERO,
            ..Self::new()
        }
    }

    pub(super) fn register(
        &mut self,
        registration: Registration,
        kind: &str,
        command: &dyn Fn() -> Command,
    ) {
        self.remember(registration);
        if let Some(link) = self.link.as_mut() {
            match link.send(&[registration]) {
                SendOutcome::Sent => return,
                SendOutcome::Skipped(error) => return report_skipped(kind, 1, &error),
                SendOutcome::Broken(error) => {
                    let short_lived = link.started.elapsed() < self.min_uptime;
                    self.retire_link();
                    if short_lived {
                        return self.start_failed(&error);
                    }
                    tracing::warn!(
                        code = LOG_CODE_WATCHDOG_UNAVAILABLE,
                        %error,
                        "看门进程已退出，重新启动并把还活着的子进程重新登记"
                    );
                }
            }
        }
        // 退避期内不重试也不逐条告警：起不来的那一次已经记过了。这期间的登记留在
        // `remembered` 里，等看门进程起来时一起补发。
        if self.retry_after.is_some_and(|at| Instant::now() < at) {
            return;
        }
        self.reap_retired();
        let mut link = match Link::start(command()) {
            Ok(link) => link,
            Err(error) => return self.start_failed(&error),
        };
        self.forget_finished();
        match link.send(&self.remembered) {
            SendOutcome::Sent => {}
            SendOutcome::Skipped(error) => report_skipped(kind, self.remembered.len(), &error),
            SendOutcome::Broken(error) => {
                self.retired.push(link.watchdog);
                return self.start_failed(&error);
            }
        }
        self.retry_after = None;
        self.link = Some(link);
    }

    fn start_failed(&mut self, error: &io::Error) {
        tracing::warn!(
            code = LOG_CODE_WATCHDOG_UNAVAILABLE,
            %error,
            "看门进程起不来，宿主崩溃时子进程可能残留"
        );
        self.retry_after = Some(Instant::now() + RESTART_BACKOFF);
    }

    fn remember(&mut self, registration: Registration) {
        if self.remembered.len() >= self.prune_at {
            self.forget_finished();
            // 清完还剩很多说明确实有这么多进程活着：门槛跟着翻倍，不然每次登记都要整表查一遍。
            self.prune_at = (self.remembered.len() * 2).max(INITIAL_PRUNE_AT);
        }
        self.remembered.push(registration);
    }

    fn forget_finished(&mut self) {
        self.remembered.retain(Registration::is_current);
    }

    fn retire_link(&mut self) {
        if let Some(link) = self.link.take() {
            self.retired.push(link.watchdog);
        }
        self.reap_retired();
    }

    fn reap_retired(&mut self) {
        self.retired
            .retain_mut(|watchdog| matches!(watchdog.try_wait(), Ok(None)));
    }

    #[cfg(test)]
    pub(super) fn link_mut(&mut self) -> Option<&mut Link> {
        self.link.as_mut()
    }

    #[cfg(test)]
    pub(super) fn remembered(&self) -> &[Registration] {
        &self.remembered
    }
}

/// `count` 大于 1 是看门进程重起后补发的那一批，`kind` 只是触发补发的那一个。
fn report_skipped(kind: &str, count: usize, error: &io::Error) {
    tracing::warn!(
        code = LOG_CODE_WATCHDOG_REGISTER_SKIPPED,
        kind,
        count,
        %error,
        "子进程没能登记给看门进程，宿主崩溃时可能残留"
    );
}
