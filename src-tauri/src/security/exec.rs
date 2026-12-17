//! oneshot 子进程执行核心（P2 任务中心自 `server/routes/shell.rs` 抽取）。
//!
//! 抽取范围 = "spawn + 超时 + 收集 + 截断"四步（设计
//! `docs/task/自动化任务中心设计.md` §6.2 / §8）：不依赖 axum，
//! [`super::server::routes`] 的 `shell_execute` handler 与任务脚本节点
//! command `task_node_exec_script` 共用同一函数，保证两条路径的执行 /
//! 超时 / 截断语义完全一致（SEC1 单一网关，不新开旁路 spawn）。
//!
//! **纪律**：抽取只搬运不改语义——命令构造（shell 包装 / 解释器解析）、
//! 安全校验（私有数据引用 / Sidecar 自保护 / Restricted 黑名单 / 产品目录）
//! 仍留在各自调用方；本模块统一施加 `piped stdio` / `kill_on_drop` /
//! `no_window`，并负责超时回收与输出解码截断。
//!
//! 超时与取消（future 被 drop）时结束整棵进程树（见 [`crate::process::process_tree`]）；
//! 正常结束只释放句柄，不杀用户用 `Start-Process` 有意起的后台进程。

use super::exec_live::{LiveSink, LiveStream};
use crate::process::host_job::KIND_SHELL;
use crate::process::output::decode_console_bytes;
use crate::process::process_tree::{ProcessTree, TerminateOnDrop};
use std::sync::Mutex;

/// oneshot 执行超时上限（秒）。原 `shell.rs::SHELL_EXECUTE_MAX_TIMEOUT_SECS`，
/// 抽取后此处为唯一定义点（shell 路由与任务脚本节点同源消费）。
pub const SHELL_EXECUTE_MAX_TIMEOUT_SECS: u64 = 3600;

/// oneshot stdout / stderr 面向消费方的截断上限（字节）。原
/// `shell.rs::SHELL_OUTPUT_MAX_BYTES`，同上抽取为唯一定义点。
pub const SHELL_OUTPUT_MAX_BYTES: usize = 32_768;

/// 缺省超时（秒）：调用方未显式给 timeout 时生效。
pub const DEFAULT_TIMEOUT_SECS: u64 = 60;

const STDOUT_TRUNCATED_SUFFIX: &str = "\n... [output truncated]";
const STDERR_TRUNCATED_SUFFIX: &str = "\n... [stderr truncated]";

/// 按字节上限截断（回退到最近的 UTF-8 字符边界），追加提示尾巴。
/// 返回是否发生了截断。
///
/// **必须**用本函数而非 `String::truncate(max)`：后者要求 `max` 恰好落在
/// 字符边界，中文等多字节输出超限时会直接 panic（线上 0.3.2~0.3.4 的
/// `is_char_boundary` 崩溃即由此触发，见 crash 日志
/// `src\security\server\routes\shell.rs:177:16` / `output_audit.rs:8:28`）。
/// SSH 远程分流（`server::routes::shell_remote`）与本地 oneshot 共用本实现。
pub(crate) fn truncate_at_char_boundary(s: &mut String, max: usize, suffix: &str) -> bool {
    if s.len() <= max {
        return false;
    }
    let mut cut = max;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    s.truncate(cut);
    s.push_str(suffix);
    true
}

/// 超时 clamp：缺省 [`DEFAULT_TIMEOUT_SECS`]，上限
/// [`SHELL_EXECUTE_MAX_TIMEOUT_SECS`]。语义与原 `clamp_shell_timeout` 一致。
pub fn clamp_shell_timeout(timeout: Option<u64>) -> u64 {
    timeout
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .min(SHELL_EXECUTE_MAX_TIMEOUT_SECS)
}

/// oneshot 执行结果（解码 + 截断后的最终形状）。
pub struct OneshotOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub truncated: bool,
}

/// oneshot 执行失败分类；错误消息格式由调用方决定（shell 路由映射到
/// `SecurityError::SandboxExecution` / `ShellTimeout`）。
pub enum OneshotError {
    Spawn(String),
    Wait(String),
    /// 超时被宿主回收：带上回收前已读到的输出（已解码、按 `max_output` 截断），
    /// 退出码固定为 -1（未知）。
    Timeout(OneshotTimeout),
}

/// 超时回收时的现场：超时秒数与已产生的部分输出。
pub struct OneshotTimeout {
    pub secs: u64,
    pub partial: OneshotOutput,
}

/// 执行一个已构造好的 oneshot 子进程：统一施加 stdio / kill_on_drop /
/// no_window，等待完成或超时回收，解码控制台输出并按 `max_output` 截断。
///
/// 调用方负责在 `cmd` 上完成 program / args / cwd / env 的构造（含 PATH
/// 注入）；本函数不读全局状态、不做安全校验。
pub async fn run_oneshot(
    cmd: tokio::process::Command,
    timeout_secs: u64,
    max_output: usize,
) -> Result<OneshotOutput, OneshotError> {
    run_oneshot_live(cmd, timeout_secs, max_output, None).await
}

/// 读完一条管道，字节累积进 `collected`；`live` 存在时同步推给实时缓冲。
/// 缓冲放在调用方而不是本函数里：超时丢弃收集 future 后，已读到的部分仍能取回。
async fn drain_pipe<R: tokio::io::AsyncRead + Unpin>(
    pipe: Option<R>,
    collected: &Mutex<Vec<u8>>,
    live: Option<&LiveSink>,
    stream: LiveStream,
) -> std::io::Result<()> {
    use tokio::io::AsyncReadExt;
    let Some(mut pipe) = pipe else {
        return Ok(());
    };
    let mut buf = [0u8; 8192];
    loop {
        let n = pipe.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        lock(collected).extend_from_slice(&buf[..n]);
        if let Some(live) = live {
            live.push(stream, &buf[..n]);
        }
    }
}

/// 与 [`run_oneshot`] 相同，另把执行期间的输出增量写入 `live`（见
/// [`super::exec_live`]）。`live` 随本函数返回而 drop，缓冲随之标记结束。
pub async fn run_oneshot_live(
    mut cmd: tokio::process::Command,
    timeout_secs: u64,
    max_output: usize,
    live: Option<LiveSink>,
) -> Result<OneshotOutput, OneshotError> {
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut cmd);
    crate::process::process_tree::prepare_tokio(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| OneshotError::Spawn(e.to_string()))?;
    crate::process::host_job::adopt_tokio(&child, KIND_SHELL);
    let mut tree = TerminateOnDrop::new(ProcessTree::adopt_tokio(&child, KIND_SHELL));
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    // 与 `wait_with_output` 同语义：两条管道读到 EOF 且进程退出才算完成；超时或
    // 取消时 `tree` 未解除，drop 即结束整棵树，`kill_on_drop` 兜底外层进程。
    let (stdout_buf, stderr_buf) = (Mutex::new(Vec::new()), Mutex::new(Vec::new()));
    let collect = async {
        let (out, err, status) = tokio::join!(
            drain_pipe(stdout_pipe, &stdout_buf, live.as_ref(), LiveStream::Stdout),
            drain_pipe(stderr_pipe, &stderr_buf, live.as_ref(), LiveStream::Stderr),
            child.wait(),
        );
        out?;
        err?;
        status
    };
    let collected =
        tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), collect).await;
    // 一次性命令可能改了任意仓库（git commit、写文件……），结束（含超时）即整体作废 git 状态缓存。
    crate::git_status::status_cache::invalidate_all();
    let timed_out = collected.is_err();
    // 只有正常完成才解除 `tree`；读管道出错与超时都保持武装，随本函数返回 drop 结束整树
    // （超时先取出部分输出再返回）。
    let exit_code = match collected {
        Ok(Ok(status)) => {
            tree.defuse();
            status.code().unwrap_or(UNKNOWN_EXIT_CODE)
        }
        Ok(Err(e)) => return Err(OneshotError::Wait(e.to_string())),
        Err(_) => UNKNOWN_EXIT_CODE,
    };
    let mut out = OneshotOutput {
        stdout: decode_console_bytes(&lock(&stdout_buf)),
        stderr: decode_console_bytes(&lock(&stderr_buf)),
        exit_code,
        truncated: false,
    };
    out.truncate(max_output);
    if timed_out {
        return Err(OneshotError::Timeout(OneshotTimeout {
            secs: timeout_secs,
            partial: out,
        }));
    }
    Ok(out)
}

/// 退出码拿不到（被信号结束 / 超时回收）时的取值。
const UNKNOWN_EXIT_CODE: i32 = -1;

/// 收集缓冲只在本模块内短暂持锁，中毒时照样取内容，不让一次 panic 丢掉输出。
fn lock(buf: &Mutex<Vec<u8>>) -> std::sync::MutexGuard<'_, Vec<u8>> {
    buf.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl OneshotOutput {
    /// 按字节上限截断 stdout / stderr；已截断过的标记保留。
    pub(crate) fn truncate(&mut self, max_output: usize) {
        let truncated =
            truncate_at_char_boundary(&mut self.stdout, max_output, STDOUT_TRUNCATED_SUFFIX)
                | truncate_at_char_boundary(&mut self.stderr, max_output, STDERR_TRUNCATED_SUFFIX);
        self.truncated |= truncated;
    }
}

#[cfg(all(test, target_os = "windows"))]
#[path = "exec_tree_tests.rs"]
mod tree_tests;

#[cfg(test)]
#[path = "exec_tests.rs"]
mod tests;
