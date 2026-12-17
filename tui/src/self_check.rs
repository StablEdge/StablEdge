//! `--self-check`（对齐稿 v2 一）：在系统临时目录建一个隔离数据根（先清过期残留），按拉起
//! 宿主的同一套找法起一个宿主，命令行只有 `--tui-self-check <隔离根>`；等它写出
//! `bridge_file_in(隔离根)`，连上、带 token 握手，确认对面 `hello.self_check` 为真，再问一次
//! 登录状态（不需要登录）。之后在同一条连接上发 `host.shutdown`，限时等宿主退出，等不到就
//! 结束进程，最后删掉隔离根。全程不进全屏界面、不读终端输入，总时长在发版检查的 10 秒以内
//! （`scripts/check-tui-dist.mjs`）。共享约定（参数、前缀、桥文件位置）在
//! `storage-locator::self_check`，宿主一侧认同一套。

use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use stabledge_storage_locator::{bridge_file_in, SELF_CHECK_DIR_PREFIX};

use crate::bridge::{
    bundled_host_exe, host_exe, parse_reply, read_bridge_file, self_check_command, HostExe,
};
use crate::i18n::t;
use crate::protocol::methods;

/// 自检到「登录状态查询有应答」为止的时长上限（含宿主启动）。
pub const SELF_CHECK_TIMEOUT: Duration = Duration::from_secs(8);
/// 从开始算起最晚到这时宿主得退掉（含体面停 sidecar 的时间），过了就结束进程。
const EXIT_BY: Duration = Duration::from_millis(9000);
/// 发完 `host.shutdown` 后最多等它的应答这么久（应答只是让宿主读完这一行再断开）。
const SHUTDOWN_REPLY_WAIT: Duration = Duration::from_millis(500);
/// 删隔离根最多花这么久（宿主刚退时 Windows 上文件可能还占着一会儿）。
const CLEANUP_BUDGET: Duration = Duration::from_millis(500);
/// 发版检查要求自检 10 秒内退出（`scripts/check-tui-dist.mjs`）。
const RELEASE_CHECK_LIMIT: Duration = Duration::from_secs(10);
const _: () = assert!(SELF_CHECK_TIMEOUT.as_millis() < EXIT_BY.as_millis());
const _: () =
    assert!(EXIT_BY.as_millis() + CLEANUP_BUDGET.as_millis() < RELEASE_CHECK_LIMIT.as_millis());
/// 等桥文件、重连、看宿主退没退、删目录重试的间隔。
const POLL_INTERVAL: Duration = Duration::from_millis(100);
/// 单次连接超时。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(1);
/// 超过这么久的同前缀目录算上次没删掉的残留，开始前顺手删掉（不碰别的进程正在用的）。
const STALE_AFTER: Duration = Duration::from_secs(10 * 60);
/// `hello` 里表示「这是自检模式的宿主」的字段。
const SELF_CHECK_FIELD: &str = "self_check";
const HELLO_ID: u64 = 0;
const AUTH_STATUS_ID: u64 = 1;
const SHUTDOWN_ID: u64 = 2;
/// Me 档多问一次模型核心状态（`me.status`，不需要登录）。
#[cfg(feature = "me")]
const ME_STATUS_ID: u64 = 3;
#[cfg(feature = "me")]
const ME_STATUS_METHOD: &str = "me.status";
const PASSED_CODE: i32 = 0;
const FAILED_CODE: i32 = 1;
/// 被信号结束、没有退出码时 `host.exitedEarly` 里显示的占位。
const NO_EXIT_CODE: &str = "?";

/// 跑自检，返回进程退出码；结果打印一行到 stdout（通过）或 stderr（失败）。
pub fn self_check() -> i32 {
    match run(Instant::now()) {
        Ok(summary) => {
            println!("{}", t!("tui:selfCheck.passed", summary = summary));
            PASSED_CODE
        }
        Err(reason) => {
            eprintln!("{}", t!("tui:selfCheck.failed", reason = reason));
            FAILED_CODE
        }
    }
}

fn run(started: Instant) -> Result<String, String> {
    // 验的是包里自带的宿主；图形包里的命令行小程序同目录没有，才按平常的找法（装好的图形版）。
    let exe = bundled_host_exe()
        .or_else(host_exe)
        .ok_or_else(|| t("tui:cli.noHost"))?;
    let temp = std::env::temp_dir();
    sweep_stale(&temp);
    let root = IsolatedRoot::create(&temp)
        .map_err(|error| t!("tui:bridge.selfCheckTempDir", error = error))?;
    let mut child = match launch(&exe, root.path()) {
        Ok(child) => child,
        Err(error) => {
            root.remove(Instant::now() + CLEANUP_BUDGET);
            return Err(spawn_failed(error));
        }
    };
    let bridge = bridge_file_in(root.path());
    let mut connection = None;
    let outcome = check(
        &bridge,
        started + SELF_CHECK_TIMEOUT,
        &mut connection,
        || exited_early(&mut child),
    );
    shut_down(&mut child, connection, started + EXIT_BY);
    root.remove(Instant::now() + CLEANUP_BUDGET);
    outcome
}

fn spawn_failed(error: std::io::Error) -> String {
    t!("tui:cli.spawnFailed", error = error)
}

/// 起自检宿主（命令见 `bridge::self_check_command`，隐藏窗口、不脱离 job 都在那里设），stdio 接空。
fn launch(exe: &HostExe, root: &Path) -> std::io::Result<Child> {
    self_check_command(exe, root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

/// 宿主已经退出时给出原因（自检宿主在桥起来前退出，不论退出码都算失败）。
fn exited_early(child: &mut Child) -> Result<(), String> {
    match child.try_wait() {
        Ok(Some(status)) => Err(exit_text(status.code())),
        _ => Ok(()),
    }
}

fn exit_text(code: Option<i32>) -> String {
    let code = code.map_or_else(|| NO_EXIT_CODE.to_owned(), |c| c.to_string());
    t!("tui:host.exitedEarly", code = code)
}

/// 让宿主退出：连着的话发 `host.shutdown`、短等它的应答（`{stopping:true}`）再断开；
/// 到 `deadline` 还没退就结束进程。没连上（宿主没起来或起错了）就不等，直接结束。
fn shut_down(child: &mut Child, connection: Option<TcpStream>, deadline: Instant) {
    let Some(mut stream) = connection else {
        let _ = child.kill();
        let _ = child.wait();
        return;
    };
    let request = json!({"id": SHUTDOWN_ID, "method": methods::HOST_SHUTDOWN, "params": {}});
    if writeln!(stream, "{request}").is_ok() {
        let wait = remaining(deadline).map_or(Duration::ZERO, |left| left.min(SHUTDOWN_REPLY_WAIT));
        if !wait.is_zero() && stream.set_read_timeout(Some(wait)).is_ok() {
            let _ = BufReader::new(&stream).read_line(&mut String::new());
        }
    }
    drop(stream);
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// 本次自检的隔离数据根：建一个新的空目录，用完由 [`IsolatedRoot::remove`] 删掉。
struct IsolatedRoot(PathBuf);

impl IsolatedRoot {
    fn create(temp: &Path) -> std::io::Result<Self> {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let path = temp.join(dir_name(std::process::id(), millis));
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }

    fn path(&self) -> &Path {
        &self.0
    }

    /// 删掉整个目录，删不掉就隔一会儿再试，到 `deadline` 为止；还删不掉就留给下次清残留。
    fn remove(self, deadline: Instant) {
        while std::fs::remove_dir_all(&self.0).is_err() && self.0.exists() {
            if Instant::now() >= deadline {
                return;
            }
            std::thread::sleep(POLL_INTERVAL);
        }
    }
}

/// 隔离根的目录名：`<前缀><pid>-<毫秒>`。
fn dir_name(pid: u32, millis: u128) -> String {
    format!("{SELF_CHECK_DIR_PREFIX}{pid}-{millis}")
}

/// 删掉系统临时目录下残留的旧自检目录：只删带前缀的真实目录（不跟随链接），只删过期的。
fn sweep_stale(temp: &Path) {
    let Ok(entries) = std::fs::read_dir(temp) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with(SELF_CHECK_DIR_PREFIX)
        {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        let stale = meta
            .modified()
            .is_ok_and(|modified| is_stale(modified, now));
        if meta.is_dir() && stale {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn is_stale(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified)
        .is_ok_and(|age| age > STALE_AFTER)
}

fn remaining(deadline: Instant) -> Option<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|left| !left.is_zero())
}

/// 连上、握手、问登录状态。连上后把连接放进 `connection`，收尾时用它发 `host.shutdown`。
/// `alive` 在等桥期间每圈调一次，宿主退了就返回原因。
fn check(
    bridge: &Path,
    deadline: Instant,
    connection: &mut Option<TcpStream>,
    alive: impl FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let (stream, token) = connect(bridge, deadline, alive)?;
    let mut writer = stream.try_clone().map_err(unusable)?;
    let mut reader = BufReader::new(stream.try_clone().map_err(unusable)?);
    *connection = Some(stream.try_clone().map_err(unusable)?);
    let hello = crate::handshake::hello_request(HELLO_ID, &token);
    writeln!(writer, "{hello}").map_err(|e| t!("tui:selfCheck.helloFailed", error = e))?;
    let hello = read_result(&stream, &mut reader, HELLO_ID, deadline)?;
    if !is_self_check_host(&hello) {
        return Err(t("tui:selfCheck.notSelfCheckHost"));
    }
    // Me：宿主要不查登录、列了 `me.models`，否则终端版发不了消息、配不了模型。
    if let Some(hint) = crate::handshake::unsupported_me_host(&hello) {
        return Err(hint);
    }
    let status = json!({"id": AUTH_STATUS_ID, "method": methods::AUTH_STATUS, "params": {}});
    writeln!(writer, "{status}").map_err(|e| t!("tui:selfCheck.statusFailed", error = e))?;
    read_result(&stream, &mut reader, AUTH_STATUS_ID, deadline)?;
    #[cfg(feature = "me")]
    {
        let me = json!({"id": ME_STATUS_ID, "method": ME_STATUS_METHOD, "params": {}});
        writeln!(writer, "{me}").map_err(|e| t!("tui:selfCheck.statusFailed", error = e))?;
        read_result(&stream, &mut reader, ME_STATUS_ID, deadline)?;
    }
    let version = hello
        .get("app_version")
        .and_then(Value::as_str)
        .map_or_else(|| t("tui:selfCheck.unknownVersion"), str::to_owned);
    Ok(t!("tui:selfCheck.hostSummary", version = version))
}

/// `hello` 的结果里 `self_check` 为真：对面是这次拉起的自检宿主，不是本机正在跑的宿主。
fn is_self_check_host(hello: &Value) -> bool {
    hello.get(SELF_CHECK_FIELD).and_then(Value::as_bool) == Some(true)
}

fn unusable(error: std::io::Error) -> String {
    t!("tui:selfCheck.connectionUnusable", error = error)
}

/// 等桥文件出现并连上，返回连接和握手 token；宿主中途退出（`alive` 报错）就直接失败。
fn connect(
    bridge: &Path,
    deadline: Instant,
    mut alive: impl FnMut() -> Result<(), String>,
) -> Result<(TcpStream, String), String> {
    let mut last = "tui:selfCheck.noBridgeFile";
    while remaining(deadline).is_some() {
        if let Some(file) = read_bridge_file(bridge) {
            let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, file.port));
            match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
                Ok(stream) => return Ok((stream, file.token)),
                Err(_) => last = "tui:selfCheck.bridgeUnreachable",
            }
        }
        alive()?;
        std::thread::sleep(POLL_INTERVAL);
    }
    let seconds = SELF_CHECK_TIMEOUT.as_secs();
    Err(t!(
        "tui:selfCheck.within",
        reason = t(last),
        seconds = seconds
    ))
}

/// 读到 `id` 对应的应答为止；其间的推送帧跳过。
fn read_result(
    stream: &TcpStream,
    reader: &mut BufReader<TcpStream>,
    id: u64,
    deadline: Instant,
) -> Result<Value, String> {
    loop {
        let left = remaining(deadline).ok_or_else(|| t("tui:selfCheck.replyTimeout"))?;
        stream.set_read_timeout(Some(left)).map_err(unusable)?;
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|_| t("tui:selfCheck.replyLost"))?;
        if read == 0 {
            return Err(t("tui:selfCheck.hostClosed"));
        }
        if let Some(result) = match_reply(&line, id) {
            return result;
        }
    }
}

/// 这一行是不是 `id` 的应答；是就给出结果，推送帧和别的 id 返回 `None`。
fn match_reply(line: &str, id: u64) -> Option<Result<Value, String>> {
    let value: Value = serde_json::from_str(line).ok()?;
    match parse_reply(&value)? {
        (got, _) if got != id => None,
        (_, Ok(result)) => Some(Ok(result)),
        (_, Err(error)) => Some(Err(t!("tui:selfCheck.rejected", error = error))),
    }
}

#[cfg(test)]
#[path = "self_check_tests.rs"]
mod tests;
