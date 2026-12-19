//! macOS：用户登录 shell 的 PATH（进程级缓存，后台解析，有超时）。
//!
//! 从访达 / 程序坞启动的 App 由 launchd 拉起，进程 PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`：
//! Homebrew（`/opt/homebrew/bin`、`/usr/local/bin`）、`~/.local/bin`（uv）、`~/.cargo/bin`、nvm 等装的
//! 命令都找不到——gh / glab 导入与「跟随 GitHub CLI 登录」、能力页 CLI 检测、用 uvx / npx 启动的 MCP、
//! Agent 终端都受影响。从终端 `open` 启动时进程 PATH 是完整的，所以容易被当成偶发。
//! Windows 的 PATH 在注册表里、对所有进程一致，domode 碰不到这个问题。
//!
//! 做法：
//! - 后台线程以「登录 + 交互」方式起一次用户 shell（`$SHELL -ilc`），用首尾标记包住打印的 `$PATH`，
//!   rc 文件往 stdout 打的杂讯不会混进来；子进程 `setsid` 脱离控制终端，带超时，超时即结束；
//! - 结果进程级缓存（一次启动只解析一次）；解析失败时回退到一组常见目录，只收实际存在的；
//! - **不** `std::env::set_var("PATH")`（多线程不安全）：需要的地方经
//!   [`crate::runtime_path::host_path_var`] 把这里的目录合并到「宿主段」末尾（去重，进程 PATH 在前），
//!   或像 forge 那样先解析出绝对路径再启动（[`tokio_command`]）；
//! - 同步读取在主线程上不等待（不卡界面，直接用已有结果或回退目录），其它线程最多等一次解析的超时。
//!
//! 见 `docs/MacOS-only/macos-merge-protection-checklist.md` §55。

use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Condvar, Mutex, Once, OnceLock, PoisonError};
use std::time::{Duration, Instant};

const ENV_PATH: &str = "PATH";
const ENV_SHELL: &str = "SHELL";
/// 取不到 `SHELL` 时的默认登录 shell。
const DEFAULT_LOGIN_SHELL: &str = "/bin/zsh";
/// 以登录 + 交互方式启动 shell，读出用户配置里的 PATH（nvm、Homebrew 等）。
const LOGIN_SHELL_FLAGS: &str = "-ilc";
/// 打印 PATH 的脚本：首尾加标记，rc 文件打到 stdout 的内容不会混进结果。
/// fish 3+ 里带引号的 `"$PATH"` 也按 `:` 连接。
const LOGIN_SHELL_SCRIPT: &str =
    "printf '%s%s%s' '__STABLEDGE_LOGIN_PATH_BEGIN__' \"$PATH\" '__STABLEDGE_LOGIN_PATH_END__'";
const MARK_BEGIN: &str = "__STABLEDGE_LOGIN_PATH_BEGIN__";
const MARK_END: &str = "__STABLEDGE_LOGIN_PATH_END__";
/// 交给登录 shell 的标记变量：用户可在 rc 里据此跳过耗时的初始化（同 VS Code 的
/// `VSCODE_RESOLVING_ENVIRONMENT`）。
const ENV_RESOLVING: &str = "STABLEDGE_RESOLVING_SHELL_ENV";
const ENV_RESOLVING_VALUE: &str = "1";

/// 登录 shell 跑完的上限；超时即结束子进程，按失败处理。
pub const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);
/// 等待解析结果时在超时之外多给的余量（线程调度、读管道）。
const WAIT_GRACE: Duration = Duration::from_secs(1);
/// shell 退出后读完 stdout 的最短等待（后台进程占着管道时不会无限等）。
const READ_GRACE: Duration = Duration::from_millis(500);
const POLL_INTERVAL: Duration = Duration::from_millis(20);
/// Rust 给进程主线程起的名字；Tauri 事件循环在主线程上。
const MAIN_THREAD_NAME: &str = "main";
const RESOLVER_THREAD_NAME: &str = "login-shell-path";
const READER_THREAD_NAME: &str = "login-shell-path-read";

/// 登录 shell 解析失败时的回退目录（绝对路径），只收实际存在的。
const FALLBACK_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt/local/bin",
    "/opt/local/sbin",
];
/// 回退目录（相对用户主目录），只收实际存在的。
const FALLBACK_HOME_DIRS: &[&str] = &[".local/bin", ".cargo/bin", ".volta/bin", ".bun/bin"];

/// 一次解析的结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LoginPath {
    /// 登录 shell 打印的原始 PATH；解析失败为 `None`。
    pub raw: Option<String>,
    /// 要合并进宿主段的目录：解析成功取其中的绝对路径（去重），失败或为空时取存在的回退目录。
    pub dirs: Vec<PathBuf>,
}

static RESOLVED: OnceLock<LoginPath> = OnceLock::new();
static START: Once = Once::new();
static DONE_LOCK: Mutex<()> = Mutex::new(());
static DONE_SIGNAL: Condvar = Condvar::new();

/// 启动时调用：在后台线程开始解析，立即返回。
pub fn prewarm() {
    start();
}

fn start() {
    START.call_once(|| {
        let spawned = std::thread::Builder::new()
            .name(RESOLVER_THREAD_NAME.into())
            .spawn(|| publish(resolve()));
        if let Err(error) = spawned {
            tracing::warn!(%error, "login shell PATH resolver thread failed to start");
            publish(fallback_only());
        }
    });
}

fn publish(value: LoginPath) {
    let _ = RESOLVED.set(value);
    let _guard = DONE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    DONE_SIGNAL.notify_all();
}

/// 等解析完成，最多 `max`；超时返回 `None`。
fn wait_resolved(max: Duration) -> Option<&'static LoginPath> {
    if let Some(value) = RESOLVED.get() {
        return Some(value);
    }
    start();
    let deadline = Instant::now() + max;
    let mut guard = DONE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    loop {
        if let Some(value) = RESOLVED.get() {
            return Some(value);
        }
        let now = Instant::now();
        if now >= deadline {
            return None;
        }
        guard = match DONE_SIGNAL.wait_timeout(guard, deadline - now) {
            Ok((guard, _)) => guard,
            Err(poisoned) => poisoned.into_inner().0,
        };
    }
}

fn on_main_thread() -> bool {
    std::thread::current().name() == Some(MAIN_THREAD_NAME)
}

fn wait_budget() -> Duration {
    LOGIN_SHELL_TIMEOUT + WAIT_GRACE
}

/// 同步取要合并进宿主段的目录。主线程不等待（还没解析完就用回退目录），其它线程最多等一次解析的超时。
pub fn search_dirs() -> Vec<PathBuf> {
    let budget = if on_main_thread() {
        Duration::ZERO
    } else {
        wait_budget()
    };
    wait_resolved(budget)
        .map(|value| value.dirs.clone())
        .unwrap_or_else(|| fallback_only().dirs)
}

/// 异步版 [`search_dirs`]：在阻塞线程池里等，不占异步工作线程。
pub async fn search_dirs_async() -> Vec<PathBuf> {
    if let Some(value) = RESOLVED.get() {
        return value.dirs.clone();
    }
    tokio::task::spawn_blocking(|| wait_resolved(wait_budget()).map(|value| value.dirs.clone()))
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| fallback_only().dirs)
}

/// 登录 shell 打印的原始 PATH：失败或超时为 `None`。
/// domode 的 `git_ops::hook_env` 仍保留自己那份解析（不改 domode 文件、降低合并冲突），这里暂只供测试；
/// 将来 domode 侧愿意复用时可直接接上。
#[cfg_attr(not(test), allow(dead_code))]
pub async fn login_shell_path() -> Option<String> {
    if let Some(value) = RESOLVED.get() {
        return value.raw.clone();
    }
    tokio::task::spawn_blocking(|| wait_resolved(wait_budget()).and_then(|value| value.raw.clone()))
        .await
        .ok()
        .flatten()
}

/// forge 跑 gh / glab 用：按「进程 PATH + 登录 shell PATH」找到程序的绝对路径来启动，子进程也拿这份
/// PATH（gh 的凭据助手等还要按 PATH 找命令）。找不到时仍按裸名启动，起不来照旧报 NotFound。
pub async fn tokio_command(program: &str) -> tokio::process::Command {
    let dirs = search_dirs_async().await;
    let current = std::env::var_os(ENV_PATH);
    let merged = crate::runtime_path::merge_path_dirs(current.as_deref(), &dirs);
    let resolved = merged
        .as_deref()
        .and_then(|path| find_in_path(program, path));
    let mut cmd = match &resolved {
        Some(path) => tokio::process::Command::new(path),
        None => tokio::process::Command::new(program),
    };
    if let Some(path) = merged {
        cmd.env(ENV_PATH, path);
    }
    cmd
}

/// 在 `path_var` 里按顺序找名为 `program` 的可执行文件（只认绝对目录；带 `/` 的程序名不查）。
pub fn find_in_path(program: &str, path_var: &OsStr) -> Option<PathBuf> {
    if program.is_empty() || program.contains('/') {
        return None;
    }
    std::env::split_paths(path_var)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(program))
        .find(|candidate| is_executable_file(candidate))
}

fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn login_shell() -> PathBuf {
    std::env::var_os(ENV_SHELL)
        .map(PathBuf::from)
        .filter(|shell| shell.is_absolute())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_LOGIN_SHELL))
}

/// 实际解析一次。单测里不起用户的登录 shell（不依赖开发机配置、不拖慢测试），只用回退目录。
fn resolve() -> LoginPath {
    if cfg!(test) {
        return fallback_only();
    }
    let started = Instant::now();
    let shell = login_shell();
    let raw = run_login_shell(
        &shell,
        &[LOGIN_SHELL_FLAGS, LOGIN_SHELL_SCRIPT],
        LOGIN_SHELL_TIMEOUT,
    );
    let value = login_path_from(raw, fallback_only);
    tracing::info!(
        resolved = value.raw.is_some(),
        dirs = value.dirs.len(),
        elapsed_ms = started.elapsed().as_millis() as u64,
        "login shell PATH resolved"
    );
    value
}

/// 由登录 shell 的输出组装结果：有可用的绝对目录就用它们，否则用回退目录（原始 PATH 仍保留给钩子）。
fn login_path_from(raw: Option<String>, fallback: impl FnOnce() -> LoginPath) -> LoginPath {
    let dirs = raw.as_deref().map(absolute_dirs).unwrap_or_default();
    if dirs.is_empty() {
        LoginPath {
            raw,
            dirs: fallback().dirs,
        }
    } else {
        LoginPath { raw, dirs }
    }
}

fn fallback_only() -> LoginPath {
    LoginPath {
        raw: None,
        dirs: fallback_dirs(dirs::home_dir().as_deref(), Path::exists),
    }
}

/// 回退目录：固定目录在前、主目录下的在后，只收 `exists` 判为存在的。
fn fallback_dirs(home: Option<&Path>, exists: impl Fn(&Path) -> bool) -> Vec<PathBuf> {
    let fixed = FALLBACK_DIRS.iter().map(PathBuf::from);
    let under_home = home
        .into_iter()
        .flat_map(|home| FALLBACK_HOME_DIRS.iter().map(move |rel| home.join(rel)));
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in fixed.chain(under_home) {
        if exists(&dir) && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

/// PATH 文本里的绝对目录，按出现顺序去重（`.`、空段等相对项丢掉）。
fn absolute_dirs(raw: &str) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(OsStr::new(raw)) {
        if dir.is_absolute() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

/// 取最后一对标记之间的文本（去掉首尾空白）；没有标记或为空时 `None`。
fn extract_marked_path(output: &str) -> Option<String> {
    let begin = output.rfind(MARK_BEGIN)? + MARK_BEGIN.len();
    let rest = &output[begin..];
    let end = rest.find(MARK_END)?;
    let text = rest[..end].trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// 起一次 `shell args...`，在 `timeout` 内读出标记包住的 PATH；起不来、退出码非 0、超时都返回 `None`。
fn run_login_shell(shell: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    let mut cmd = Command::new(shell);
    cmd.args(args)
        .env(ENV_RESOLVING, ENV_RESOLVING_VALUE)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    detach_from_terminal(&mut cmd);
    let mut child = cmd
        .spawn()
        .inspect_err(|error| tracing::info!(%error, "login shell failed to start"))
        .ok()?;
    let output = child.stdout.take().and_then(spawn_reader);
    let Some(output) = output else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL_INTERVAL),
            _ => break None,
        }
    };
    let Some(status) = status else {
        tracing::info!("login shell timed out");
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    if !status.success() {
        return None;
    }
    let remaining = deadline
        .saturating_duration_since(Instant::now())
        .max(READ_GRACE);
    let bytes = output.recv_timeout(remaining).ok()?;
    extract_marked_path(&String::from_utf8_lossy(&bytes))
}

/// 在独立线程里读完 stdout：shell 拉起的后台进程可能一直占着管道，主流程只按超时等。
fn spawn_reader(mut stdout: std::process::ChildStdout) -> Option<mpsc::Receiver<Vec<u8>>> {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name(READER_THREAD_NAME.into())
        .spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.read_to_end(&mut buf);
            let _ = tx.send(buf);
        })
        .ok()?;
    Some(rx)
}

/// 新会话、无控制终端：在终端里跑的开发版 / 测试，交互 shell 不会去抢终端前台或从 /dev/tty 读命令。
fn detach_from_terminal(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: setsid 是 async-signal-safe，fork 后、exec 前调用安全。
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(test)]
#[path = "macos_login_path_tests.rs"]
mod tests;
