//! 启动失败后的分支选择：更新挂起时直接启动新版本目录里的 exe，否则换干净 profile 重试一次。
//!
//! 真正拉进程的那一步由调用方以闭包传入（生产是 [`super::process::EdgeProcess`] 的单次启动），
//! 现场探测也可注入，所以这里的分支不起 Edge 就能单测。
//!
//! 伪代码：
//! ```text
//! first = attempt(exe, profile)            // 成功或超时直接返回
//! evidence = probe(exe); 写诊断日志（移交类失败带进程现场）
//! if first 是「管道断开 + 移交类退出码」 && evidence 判为挂起:
//!     没有 <pv>\msedge.exe           → EDGE_UPDATE_PENDING
//!     结束首次启动的 Job，最多等 REAP_TIMEOUT 让它退完（它可能占着同一个 profile）
//!     attempt(<pv>\msedge.exe, profile) 成功 → 返回；失败 → EDGE_UPDATE_PENDING（附原因）
//! else:
//!     放掉首次启动的 Job（系统异步结束它）
//!     attempt(exe, profile.retry)       失败 → 汇总两次原因 + 下一步建议
//! ```
//!
//! Linux 上驱动的是 Google Chrome：没有 Edge 更新挂起（探测恒为「没挂起」），只走换目录那一支；
//! 报错句换成写 Chrome 名字的那一版（见 [`super::launch_failure`]），不带 Edge 的下一步建议。

use super::super::AgentBrowserError;
use super::codes;
use super::diagnosis::{log_launch_failure, ProcessSnapshot};
#[cfg(target_os = "linux")]
use super::launch_failure::launch_failed_message;
#[cfg(target_os = "linux")]
pub(super) use super::launch_failure::pipe_closed_message;
use super::leftover::{reap, Leftover, REAP_TIMEOUT};
use super::pending_update::{PendingUpdate, UpdateEvidence};
use super::process::fallback_profile_dir;
use std::future::Future;
use std::path::{Path, PathBuf};

/// 单次启动的失败原因；分支选择要分辨「管道断开」和它的退出码。
#[derive(Debug)]
pub enum LaunchFailure {
    /// 进程活着但握手超时（秒）。换目录也快不了，不重试。
    Timeout(u64),
    /// 握手前管道就断了。
    PipeClosed {
        /// 宽限期内拿到的退出码。
        exit_code: Option<u32>,
        message: String,
        /// 移交类失败时拍下的进程现场（诊断用）。
        snapshot: Option<ProcessSnapshot>,
        /// 首次启动留下的进程（Job）；兜底启动前要先结束它。
        leftover: Option<Box<dyn Leftover>>,
    },
    /// 其它：建 profile 目录失败、拉起进程失败等。
    Other(String),
}

/// 退出码是否说明「这个进程把启动交给了别的进程」。
pub fn is_handoff_exit(exit_code: Option<u32>) -> bool {
    exit_code
        .and_then(|code| i32::try_from(code).ok())
        .is_some_and(|code| codes::HANDOFF_EXIT_CODES.contains(&code))
}

impl LaunchFailure {
    /// 没有现场、没有残留进程的管道断开（单测用；生产在 `process.rs` 里带上现场和 Job 构造）。
    #[cfg(test)]
    pub fn pipe_closed(exit_code: Option<u32>, message: String) -> Self {
        LaunchFailure::PipeClosed {
            exit_code,
            message,
            snapshot: None,
            leftover: None,
        }
    }

    pub fn exit_code(&self) -> Option<u32> {
        match self {
            LaunchFailure::PipeClosed { exit_code, .. } => *exit_code,
            _ => None,
        }
    }

    /// 管道断开且退出码属于移交类。
    pub fn is_handoff(&self) -> bool {
        is_handoff_exit(self.exit_code())
    }

    // 只有诊断日志读现场；Linux 上不拍现场、不记诊断行，生产里没人读它。
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    pub fn snapshot(&self) -> Option<&ProcessSnapshot> {
        match self {
            LaunchFailure::PipeClosed { snapshot, .. } => snapshot.as_ref(),
            _ => None,
        }
    }

    /// 取走残留进程的所有权（之后由调用方决定结束还是放掉）。
    fn take_leftover(&mut self) -> Option<Box<dyn Leftover>> {
        match self {
            LaunchFailure::PipeClosed { leftover, .. } => leftover.take(),
            _ => None,
        }
    }
}

impl std::fmt::Display for LaunchFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LaunchFailure::Timeout(secs) => write!(f, "{}", AgentBrowserError::Timeout(*secs)),
            LaunchFailure::PipeClosed { message, .. } | LaunchFailure::Other(message) => {
                f.write_str(message)
            }
        }
    }
}

/// 管道断开时的报错句：退出码 + 已知释义 + stderr 尾部。
#[cfg(windows)]
pub fn pipe_closed_message(exit_code: Option<u32>, stderr_tail: &str) -> String {
    let code = exit_code.map_or_else(|| codes::EXIT_CODE_UNKNOWN.to_string(), |c| c.to_string());
    let why = exit_code
        .and_then(|c| i32::try_from(c).ok())
        .and_then(codes::explain)
        .map(|why| format!("{}{why}", codes::WHY_SEPARATOR))
        .unwrap_or_default();
    let mut message = codes::PIPE_CLOSED_TEMPLATE
        .replace(codes::PLACEHOLDER_CODE, &code)
        .replace(codes::PLACEHOLDER_WHY, &why);
    if !stderr_tail.is_empty() {
        message.push_str(codes::STDERR_PREFIX);
        message.push_str(stderr_tail);
    }
    message
}

/// 按上面的伪代码启动。`probe` 拿 `exe` 探测安装现场；`attempt(exe, profile)` 做一次真正的启动。
pub async fn launch_with_fallback<T, P, A, Fut>(
    exe: &Path,
    profile_dir: &Path,
    probe: P,
    attempt: A,
) -> Result<T, AgentBrowserError>
where
    P: FnOnce(&Path) -> UpdateEvidence,
    A: FnMut(PathBuf, PathBuf) -> Fut,
    Fut: Future<Output = Result<T, LaunchFailure>>,
{
    launch_with_fallback_within(exe, profile_dir, probe, attempt, REAP_TIMEOUT).await
}

/// 同 [`launch_with_fallback`]，等残留进程退出的上限由调用方给（单测用短时限）。
pub async fn launch_with_fallback_within<T, P, A, Fut>(
    exe: &Path,
    profile_dir: &Path,
    probe: P,
    mut attempt: A,
    reap_budget: std::time::Duration,
) -> Result<T, AgentBrowserError>
where
    P: FnOnce(&Path) -> UpdateEvidence,
    A: FnMut(PathBuf, PathBuf) -> Fut,
    Fut: Future<Output = Result<T, LaunchFailure>>,
{
    let mut first = match attempt(exe.to_path_buf(), profile_dir.to_path_buf()).await {
        Ok(launched) => return Ok(launched),
        Err(LaunchFailure::Timeout(secs)) => return Err(AgentBrowserError::Timeout(secs)),
        Err(failure) => failure,
    };
    let evidence = probe(exe);
    log_launch_failure(exe, &first, &evidence);
    let leftover = first.take_leftover();
    if first.is_handoff() {
        if let Some(pending) = evidence.pending() {
            let Some(versioned) = pending.versioned_exe.clone() else {
                return Err(no_versioned_exe(&pending, &first));
            };
            reap(leftover, reap_budget).await;
            let target = (versioned.as_path(), profile_dir);
            return launch_versioned(&pending, &evidence, target, &first, attempt).await;
        }
    }
    // 换了 profile 就不会撞上残留进程，不必等它们退完；放掉 Job，系统异步结束里面的进程。
    drop(leftover);
    retry_on_fresh_profile(exe, profile_dir, &first, &evidence, attempt).await
}

fn no_versioned_exe(pending: &PendingUpdate, first: &LaunchFailure) -> AgentBrowserError {
    tracing::error!(
        target: "stabledge::agent_browser",
        error = %first,
        pv = pending.pv.as_deref(),
        opv = pending.opv.as_deref(),
        "Edge update is pending and no versioned msedge.exe is available; not retrying"
    );
    AgentBrowserError::Internal(pending.message(None))
}

/// 更新挂起：绕过旧壳，用原 profile 直接启动 `<pv>\msedge.exe`。
///
/// 不是官方入口：Edge 自己只从 `Application\msedge.exe` 启动。但这个 exe 就是更新落地后旧壳
/// 要重启成的那个新版本，直接起它能拿到 fd 3/4；跳过 `.retry`，换 profile 对这种失败没用。
async fn launch_versioned<T, A, Fut>(
    pending: &PendingUpdate,
    evidence: &UpdateEvidence,
    (versioned, profile_dir): (&Path, &Path),
    first: &LaunchFailure,
    mut attempt: A,
) -> Result<T, AgentBrowserError>
where
    A: FnMut(PathBuf, PathBuf) -> Fut,
    Fut: Future<Output = Result<T, LaunchFailure>>,
{
    tracing::warn!(
        target: "stabledge::agent_browser",
        error = %first,
        exe = %versioned.display(),
        pv = pending.pv.as_deref(),
        opv = pending.opv.as_deref(),
        profile = %profile_dir.display(),
        "Edge update is pending; launching the versioned msedge.exe directly (not an official entry point)"
    );
    match attempt(versioned.to_path_buf(), profile_dir.to_path_buf()).await {
        Ok(launched) => Ok(launched),
        Err(second) => {
            log_launch_failure(versioned, &second, evidence);
            Err(AgentBrowserError::Internal(
                pending.message(Some((versioned, &second.to_string()))),
            ))
        }
    }
}

/// 没有检测到更新挂起：与原来一样，换一个干净的兄弟 profile 目录重试一次。
///
/// Edge 拒绝某个 `--user-data-dir` 的原因（被另一实例占着、崩溃残留、更高版本创建）在
/// 进程外分辨不出来，但都能靠换目录绕开；代价是丢掉已注入的登录态，下一次 `open` 会从
/// 用户内嵌浏览器重新同步 Cookie，比整个浏览器不可用要好。
async fn retry_on_fresh_profile<T, A, Fut>(
    exe: &Path,
    profile_dir: &Path,
    first: &LaunchFailure,
    evidence: &UpdateEvidence,
    mut attempt: A,
) -> Result<T, AgentBrowserError>
where
    A: FnMut(PathBuf, PathBuf) -> Fut,
    Fut: Future<Output = Result<T, LaunchFailure>>,
{
    let fallback = fallback_profile_dir(profile_dir);
    tracing::error!(
        target: "stabledge::agent_browser",
        error = %first,
        profile = %profile_dir.display(),
        retry_profile = %fallback.display(),
        "Edge launch failed; retrying once on a fresh profile dir"
    );
    match attempt(exe.to_path_buf(), fallback.clone()).await {
        Ok(launched) => Ok(launched),
        Err(second) => {
            log_launch_failure(exe, &second, evidence);
            Err(AgentBrowserError::Internal(launch_failed_message(
                profile_dir,
                &fallback,
                first,
                &second,
            )))
        }
    }
}

/// 两次都失败的汇总报错，末尾总带下一步建议。
#[cfg(windows)]
fn launch_failed_message(
    profile_dir: &Path,
    fallback: &Path,
    first: &LaunchFailure,
    second: &LaunchFailure,
) -> String {
    let mut message = codes::LAUNCH_FAILED_TEMPLATE
        .replace(
            codes::PLACEHOLDER_PROFILE,
            &profile_dir.display().to_string(),
        )
        .replace(codes::PLACEHOLDER_RETRY, &fallback.display().to_string())
        .replace(codes::PLACEHOLDER_FIRST, &first.to_string())
        .replace(codes::PLACEHOLDER_SECOND, &second.to_string());
    if !message.ends_with(codes::SENTENCE_END) {
        message.push(codes::SENTENCE_END);
    }
    message.push_str(codes::LAUNCH_NEXT_STEP);
    message
}

#[cfg(test)]
#[path = "launch_plan_tests.rs"]
mod tests;
