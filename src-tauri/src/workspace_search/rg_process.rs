//! ripgrep 子进程执行的共享基础设施。
//!
//! 两种消费者共用本模块，避免"进程 spawn / 超时 / 输出解码"逻辑在
//! Security Gateway 与工作区检索 Tauri 命令之间重复实现（需求 §1/§15）：
//! - [`run_rg_capture`]：一次性捕获全部 stdout/stderr（Security Gateway
//!   `/secure/search` 沿用这个语义，只是把执行细节委托到这里）。
//! - [`stream_rg_lines`]：逐行读取 stdout，支持通过 `watch` 信号立即取消 +
//!   整体超时（工作区检索需要"新检索取消旧检索"与"超时截断"）；只有图形版用，只在 `gui` 下编。

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
#[cfg(feature = "gui")]
use tokio::io::{AsyncBufReadExt, BufReader};
#[cfg(feature = "gui")]
use tokio::sync::watch;

use crate::process::host_job;

/// 一次性捕获的进程输出。
pub struct RgOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// 进程执行失败的原因；调用方按需映射到自己的错误类型。
#[derive(Debug)]
pub enum RgRunError {
    Spawn(String),
    Wait(String),
    Timeout(u64),
}

impl std::fmt::Display for RgRunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RgRunError::Spawn(m) => write!(f, "spawn ripgrep: {m}"),
            RgRunError::Wait(m) => write!(f, "wait ripgrep: {m}"),
            RgRunError::Timeout(s) => write!(f, "ripgrep timed out after {s}s"),
        }
    }
}

/// Windows 下非 UTF-8 输出按 GBK 解码兜底；其余平台按 UTF-8 lossy。
pub fn decode_process_output(raw: &[u8]) -> String {
    match String::from_utf8(raw.to_vec()) {
        Ok(s) => s,
        Err(_) => {
            if cfg!(target_os = "windows") {
                let (decoded, _, _) = encoding_rs::GBK.decode(raw);
                decoded.into_owned()
            } else {
                String::from_utf8_lossy(raw).into_owned()
            }
        }
    }
}

fn build_command(rg_path: &Path, cwd: &Path, args: &[String]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(rg_path);
    cmd.args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut cmd);
    cmd
}

/// 一次性执行 rg 并等待完整退出（不支持中途取消，供 Security Gateway 沿用
/// 既有语义）。
pub async fn run_rg_capture(
    rg_path: &Path,
    cwd: &Path,
    args: Vec<String>,
    timeout: Duration,
) -> Result<RgOutput, RgRunError> {
    let mut cmd = build_command(rg_path, cwd, &args);
    let child = host_job::spawn_adopted(&mut cmd, host_job::KIND_SEARCH)
        .map_err(|e| RgRunError::Spawn(e.to_string()))?;
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| RgRunError::Timeout(timeout.as_secs()))?
        .map_err(|e| RgRunError::Wait(e.to_string()))?;
    Ok(RgOutput {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: decode_process_output(&output.stdout),
        stderr: decode_process_output(&output.stderr),
    })
}

/// 逐行处理的下一步动作。
#[cfg(feature = "gui")]
pub enum LineAction {
    Continue,
    /// 已达到调用方自己的上限（命中数/文件数），停止读取并标记为 truncated。
    StopTruncated,
}

/// 流式读取结果状态：见 `constants::STATUS_*`（本模块不直接依赖那些常量，
/// 由调用方把 `&'static str` 映射到自己的 DTO 字段）。
#[cfg(feature = "gui")]
pub struct StreamOutcome {
    pub status: &'static str,
    /// 子进程退出码；`None` 表示未能等到退出（理论上不应发生，kill 后仍会 reap）。
    pub exit_code: Option<i32>,
    /// stderr 全量文本（用于 `status == ok` 但 `exit_code` 非 0/1 时的诊断）。
    pub stderr: String,
}

/// 流式执行 rg：逐行喂给 `on_line`，同时用 `select!` 监听取消信号与整体超时。
/// 结束前总会尝试 kill 子进程并 reap，避免残留僵尸/句柄泄漏。
#[cfg(feature = "gui")]
pub async fn stream_rg_lines<F>(
    rg_path: &Path,
    cwd: &Path,
    args: Vec<String>,
    mut cancel_rx: watch::Receiver<bool>,
    timeout: Duration,
    mut on_line: F,
) -> Result<StreamOutcome, RgRunError>
where
    F: FnMut(&str) -> LineAction,
{
    use super::constants::{STATUS_CANCELLED, STATUS_OK, STATUS_TRUNCATED};

    let mut cmd = build_command(rg_path, cwd, &args);
    let mut child = host_job::spawn_adopted(&mut cmd, host_job::KIND_SEARCH)
        .map_err(|e| RgRunError::Spawn(e.to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| RgRunError::Spawn("child stdout not piped".to_string()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| RgRunError::Spawn("child stderr not piped".to_string()))?;
    let mut lines = BufReader::new(stdout).lines();
    // 并发排空 stderr，避免大量错误输出把 OS 管道缓冲区打满、反过来卡住
    // 子进程写 stdout（进而卡住本函数的读循环直到超时）。
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut reader = stderr;
        let _ = tokio::io::AsyncReadExt::read_to_end(&mut reader, &mut buf).await;
        decode_process_output(&buf)
    });

    let sleep = tokio::time::sleep(timeout);
    tokio::pin!(sleep);

    let mut status = STATUS_OK;
    loop {
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                status = STATUS_CANCELLED;
                break;
            }
            _ = &mut sleep => {
                status = STATUS_TRUNCATED;
                break;
            }
            line = lines.next_line() => {
                match line {
                    Ok(Some(l)) => {
                        if let LineAction::StopTruncated = on_line(&l) {
                            status = STATUS_TRUNCATED;
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }

    let _ = child.start_kill();
    let wait_result = child.wait().await;
    let stderr_text = stderr_task.await.unwrap_or_default();
    Ok(StreamOutcome {
        status,
        exit_code: wait_result.ok().and_then(|s| s.code()),
        stderr: stderr_text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_process_output_roundtrips_ascii() {
        assert_eq!(decode_process_output(b"hello"), "hello");
    }

    /// Linux 上两条启动路径都要让 rg 自立进程组。拿 `sh` 当 rg，让它报告自己的进程组。
    #[cfg(target_os = "linux")]
    mod process_group {
        use super::super::*;
        use crate::process::host_job::group_probe;

        const SHELL: &str = "/bin/sh";
        const TIMEOUT: Duration = Duration::from_secs(20);

        fn probe_args() -> Vec<String> {
            vec!["-c".to_owned(), group_probe::SCRIPT.to_owned()]
        }

        #[tokio::test]
        async fn capture_path_runs_in_its_own_process_group() {
            let cwd = tempfile::tempdir().unwrap();
            let output = run_rg_capture(Path::new(SHELL), cwd.path(), probe_args(), TIMEOUT)
                .await
                .expect("run");
            assert!(group_probe::output_shows_group_leader(&output.stdout));
        }

        // 流式读行（stream_rg_lines、LineAction、watch）只在图形版编，纯终端宿主的单测里不编这一条。
        #[cfg(feature = "gui")]
        #[tokio::test]
        async fn stream_path_runs_in_its_own_process_group() {
            let cwd = tempfile::tempdir().unwrap();
            let (_cancel_tx, cancel_rx) = watch::channel(false);
            let mut seen = String::new();
            stream_rg_lines(
                Path::new(SHELL),
                cwd.path(),
                probe_args(),
                cancel_rx,
                TIMEOUT,
                |line| {
                    seen.push_str(line);
                    seen.push('\n');
                    LineAction::Continue
                },
            )
            .await
            .expect("run");
            assert!(group_probe::output_shows_group_leader(&seen));
        }
    }

    #[test]
    fn rg_run_error_display_includes_context() {
        assert!(RgRunError::Timeout(30).to_string().contains("30s"));
        assert!(RgRunError::Spawn("boom".into())
            .to_string()
            .contains("boom"));
    }
}
