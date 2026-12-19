//! 集成测试的公共工具：启动真二进制、建临时目录、拼公共规则。
//!
//! 依赖系统里的 python3 / cat / unshare / true；缺了就明确失败，不悄悄跳过，
//! 免得「测试全绿」其实什么都没测。

#![allow(dead_code)]

/// 端到端测试（run_e2e.rs、run_e2e_isolation.rs）专用的工具；其他测试文件不用，
/// 靠上面的 allow 免警告。
pub mod e2e;
/// 「不隔离网络时不给监听」两个测试文件共用的脚本。
pub mod net_listen;

use std::ffi::{OsStr, OsString};
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const BIN: &str = env!("CARGO_BIN_EXE_stabledge-sandbox");
pub const PYTHON: &str = "/usr/bin/python3";
pub const CAT: &str = "/usr/bin/cat";
pub const UNSHARE: &str = "/usr/bin/unshare";
pub const TRUE: &str = "/usr/bin/true";

/// 不加额外规则时传这个。
pub const NO_EXTRA: [&str; 0] = [];

/// `--net` 的两个取值：断网、不隔离网络。
pub const NET_DENY: &str = "deny";
pub const NET_HOST: &str = "host";

/// 断言系统依赖存在。
pub fn require(path: &str) {
    assert!(
        Path::new(path).exists(),
        "集成测试依赖 {path}，本机没有。请先安装（python3 / coreutils / util-linux）后再跑。"
    );
}

/// 测试专用的唯一临时目录，结束时删除。不引入 tempfile 依赖。
pub struct TempDir {
    path: PathBuf,
}

static SEQ: AtomicU64 = AtomicU64::new(0);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = SEQ.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "stabledge-sbx-it-{tag}-{}-{nanos}-{seq}",
            std::process::id()
        ));
        // 用 create_dir 而不是 create_dir_all：目录已存在就失败，保证唯一。
        std::fs::create_dir(&path).expect("创建临时目录失败");
        TempDir { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 建一个子目录并返回路径。
    pub fn subdir(&self, name: &str) -> PathBuf {
        let dir = self.path.join(name);
        std::fs::create_dir(&dir).expect("创建子目录失败");
        dir
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 每个测试都带的公共规则：系统目录只读 / 可执行，/dev/null 可写，断网。
pub fn base_rules() -> Vec<OsString> {
    base_rules_net(NET_DENY)
}

/// 同 `base_rules`，`--net` 的值由调用方给。
pub fn base_rules_net(net: &str) -> Vec<OsString> {
    let mut rules: Vec<OsString> = [
        "--rx",
        "/usr",
        "--ro",
        "/etc",
        "--ro",
        "/proc",
        "--rw",
        "/dev/null",
    ]
    .iter()
    .map(OsString::from)
    .collect();
    for dir in ["/lib", "/lib64", "/bin"] {
        if Path::new(dir).exists() {
            rules.push("--rx".into());
            rules.push(dir.into());
        }
    }
    rules.push("--net".into());
    rules.push(net.into());
    rules
}

/// 拼一条 `stabledge-sandbox inner <公共规则> <extra> -- <program> <args>` 命令（不运行）。
pub fn sandbox_cmd<I, S>(extra: I, program: impl AsRef<OsStr>, args: &[&str]) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    sandbox_cmd_net(NET_DENY, extra, program, args)
}

/// 同 `sandbox_cmd`，`--net` 的值由调用方给。
pub fn sandbox_cmd_net<I, S>(
    net: &str,
    extra: I,
    program: impl AsRef<OsStr>,
    args: &[&str],
) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut cmd = Command::new(BIN);
    cmd.arg("inner")
        .args(base_rules_net(net))
        .args(extra)
        .arg("--")
        .arg(program)
        .args(args);
    cmd
}

/// 拼命令并运行，返回输出。
pub fn run_sandboxed<I, S>(extra: I, program: impl AsRef<OsStr>, args: &[&str]) -> Output
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    sandbox_cmd(extra, program, args)
        .output()
        .expect("启动 stabledge-sandbox 失败")
}

/// 直接用给定参数运行启动器（用来测参数错误，不带公共规则）。
pub fn run_raw(args: &[&str]) -> Output {
    Command::new(BIN)
        .args(args)
        .output()
        .expect("启动 stabledge-sandbox 失败")
}

/// 在本机回环上开一个 TCP 监听口，返回它和端口号的十进制写法（端口由内核挑）。网络用例只连它，
/// 不连外网。
pub fn loopback_listener() -> (TcpListener, String) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("测试进程监听回环");
    let port = listener.local_addr().expect("取监听地址").port();
    (listener, port.to_string())
}

/// 监听口上是否已经有一条连进来的连接。连接在对方 connect 返回时就已经排进队列，所以对方
/// 退出以后再看也看得到；不阻塞，没有就是没有。
pub fn has_pending_connection(listener: &TcpListener) -> bool {
    listener.set_nonblocking(true).expect("改成非阻塞");
    listener.accept().is_ok()
}

pub fn stdout_text(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

pub fn stderr_text(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

/// 断言成功退出；失败时把 stderr 带出来方便定位。
pub fn assert_success(out: &Output, what: &str) {
    assert!(
        out.status.success(),
        "{what} 应成功，实际 {:?}\nstdout: {}\nstderr: {}",
        out.status,
        stdout_text(out),
        stderr_text(out)
    );
}

/// 断言退出码和 stderr 的错误码前缀。
pub fn assert_failure(out: &Output, code: i32, error_code: &str) {
    let stderr = stderr_text(out);
    assert_eq!(
        out.status.code(),
        Some(code),
        "退出码不符，stderr: {stderr}"
    );
    let prefix = format!("stabledge-sandbox: {error_code}");
    assert!(
        stderr.starts_with(&prefix),
        "stderr 应以 {prefix} 开头，实际：{stderr}"
    );
}
