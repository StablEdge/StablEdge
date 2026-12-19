//! 安装步骤的子进程执行层：行级日志采集、取消、停滞看门狗。
//!
//! 从 `install.rs` 拆出，后者只保留"装哪些东西、按什么顺序"的编排。

use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::{watch, Mutex};

use super::progress::{InstallLog, StallWatch};
use crate::process::host_job::{kill_adopted, spawn_adopted, KIND_AI_RUNTIME};

/// 模型下载的停滞判定窗口。实测 `hf download` 会挂成僵尸态（进程存活、零 CPU、
/// 零 TCP 连接、零磁盘写入），宿主此前会无限等下去。5 分钟无字节增长即认定挂死。
pub(super) const MODEL_STALL_LIMIT: Duration = Duration::from_secs(300);
pub(super) const MODEL_STALL_POLL: Duration = Duration::from_secs(30);
/// 停滞后的重试次数。下载可断点续传，重试成本只是重连。
pub(super) const MODEL_DOWNLOAD_ATTEMPTS: u32 = 3;
/// 停滞错误前缀：与普通失败区分，只有它才触发重试。
pub(super) const STALLED_PREFIX: &str = "AI_RUNTIME_COMMAND_STALLED:";

/// 保留 stderr 末尾的字节数：足够覆盖 git/uv/hf 的最终报错，避免无界缓存。
const STDERR_TAIL_BYTES: usize = 4096;
/// 拼进错误消息（会直接显示在插件 UI）的 stderr 片段上限。
const ERROR_SNIPPET_CHARS: usize = 400;
/// 单行未换行输出的强制切分长度：防止无 `\n` 的输出把内存吃干。
const MAX_PENDING_BYTES: usize = 8 * 1024;

pub(super) async fn run_command(
    label: &str,
    command: &mut Command,
    cancel: &mut watch::Receiver<bool>,
    log: &Arc<Mutex<InstallLog>>,
    stall: Option<StallWatch>,
) -> Result<(), String> {
    // stdout 也要收：`hf download` 把最终落地路径写在 stdout，此前被丢进 null。
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::process::no_window::apply_tokio(command);
    log.lock().await.push(label, "$ start");
    let mut child = spawn_adopted(command, KIND_AI_RUNTIME)
        .map_err(|error| format!("AI_RUNTIME_COMMAND_FAILED:{label}:{error}"))?;
    let stdout_task = spawn_pump(child.stdout.take(), label, log, false);
    let stderr_task = spawn_pump(child.stderr.take(), label, log, true);
    let watchdog = async {
        match &stall {
            Some(watch) => watch.wait_for_stall().await,
            // 未启用看门狗的步骤：永不触发这个分支。
            None => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        status = child.wait() => {
            let status = status.map_err(|error| format!("AI_RUNTIME_COMMAND_FAILED:{label}:{error}"))?;
            let tail = stderr_task.await.unwrap_or_default();
            let _ = stdout_task.await;
            let tail = tail.trim();
            if status.success() {
                tracing::debug!(target: "ai_runtime", label, "install command succeeded");
                log.lock().await.push(label, "$ done");
                Ok(())
            } else {
                tracing::warn!(
                    target: "ai_runtime",
                    label,
                    %status,
                    stderr_tail = %tail,
                    "install command failed"
                );
                let snippet: String = tail
                    .chars()
                    .rev()
                    .take(ERROR_SNIPPET_CHARS)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<String>()
                    .replace(['\r', '\n'], " ");
                log.lock().await.push(label, &format!("$ failed: {status}"));
                Err(format!("AI_RUNTIME_COMMAND_FAILED:{label}:{status}:{snippet}"))
            }
        }
        _ = cancel.changed() => {
            let _ = kill_adopted(&mut child).await;
            stderr_task.abort();
            stdout_task.abort();
            log.lock().await.push(label, "$ cancelled");
            Err("AI_RUNTIME_JOB_CANCELLED".to_owned())
        }
        () = watchdog => {
            let _ = kill_adopted(&mut child).await;
            stderr_task.abort();
            stdout_task.abort();
            let minutes = MODEL_STALL_LIMIT.as_secs() / 60;
            tracing::warn!(target: "ai_runtime", label, minutes, "install command stalled; killed");
            log.lock().await.push(
                label,
                &format!("$ stalled: {minutes} 分钟无字节增长，已杀掉子进程"),
            );
            Err(format!("{STALLED_PREFIX}{label}"))
        }
    }
}

/// 把子进程输出按行喂进日志。
///
/// 按 `\n` **和 `\r`** 双分隔：tqdm/uv 的进度条用 `\r` 原地刷新，只切 `\n`
/// 会攒成一整坨几十 KB 的不可读长行。`keep_tail` 仅 stderr 需要——失败时的
/// 错误片段仍从 stderr 尾部截取。
fn spawn_pump<R>(
    reader: Option<R>,
    label: &str,
    log: &Arc<Mutex<InstallLog>>,
    keep_tail: bool,
) -> tokio::task::JoinHandle<String>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let label = label.to_owned();
    let log = log.clone();
    tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let Some(mut reader) = reader else {
            return String::new();
        };
        let mut tail: Vec<u8> = Vec::new();
        let mut pending: Vec<u8> = Vec::new();
        let mut buf = [0u8; 4096];
        while let Ok(read) = reader.read(&mut buf).await {
            if read == 0 {
                break;
            }
            if keep_tail {
                tail.extend_from_slice(&buf[..read]);
                if tail.len() > STDERR_TAIL_BYTES {
                    tail.drain(..tail.len() - STDERR_TAIL_BYTES);
                }
            }
            for &byte in &buf[..read] {
                if byte == b'\n' || byte == b'\r' {
                    flush_line(&mut pending, &label, &log).await;
                } else {
                    pending.push(byte);
                    if pending.len() >= MAX_PENDING_BYTES {
                        flush_line(&mut pending, &label, &log).await;
                    }
                }
            }
        }
        flush_line(&mut pending, &label, &log).await;
        String::from_utf8_lossy(&tail).into_owned()
    })
}

async fn flush_line(pending: &mut Vec<u8>, label: &str, log: &Arc<Mutex<InstallLog>>) {
    if pending.is_empty() {
        return;
    }
    let text = String::from_utf8_lossy(pending).into_owned();
    pending.clear();
    if text.trim().is_empty() {
        return;
    }
    log.lock().await.push(label, &text);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log_handle(dir: &tempfile::TempDir) -> Arc<Mutex<InstallLog>> {
        Arc::new(Mutex::new(InstallLog::new(dir.path().join("install.log"))))
    }

    /// 长时间运行且不写磁盘的命令，用来触发看门狗。
    fn sleeper() -> Command {
        if cfg!(windows) {
            let mut command = Command::new("cmd");
            command.args(["/c", "ping -n 30 127.0.0.1 > nul"]);
            command
        } else {
            let mut command = Command::new("sh");
            command.args(["-c", "sleep 30"]);
            command
        }
    }

    #[tokio::test]
    async fn stdout_and_stderr_land_in_the_log() {
        let dir = tempfile::tempdir().unwrap();
        let log = log_handle(&dir);
        let (_tx, mut cancel) = watch::channel(false);
        let mut command = if cfg!(windows) {
            let mut command = Command::new("cmd");
            command.args(["/c", "echo out-line && echo err-line 1>&2"]);
            command
        } else {
            let mut command = Command::new("sh");
            command.args(["-c", "echo out-line; echo err-line 1>&2"]);
            command
        };
        run_command("probe", &mut command, &mut cancel, &log, None)
            .await
            .expect("命令应成功");
        let tail = log
            .lock()
            .await
            .tail(super::super::progress::LOG_TAIL_LINES);
        let joined = tail.join("\n");
        assert!(joined.contains("out-line"), "stdout 必须进日志：{joined}");
        assert!(joined.contains("err-line"), "stderr 必须进日志：{joined}");
        assert!(joined.contains("$ done"), "成功也要留痕，便于对齐阶段耗时");
        assert!(
            std::fs::read_to_string(dir.path().join("install.log"))
                .unwrap()
                .contains("out-line"),
            "日志必须落盘，否则失败后 staging 被删就查不到原因"
        );
    }

    #[tokio::test]
    async fn watchdog_kills_a_stalled_command() {
        let dir = tempfile::tempdir().unwrap();
        let log = log_handle(&dir);
        let (_tx, mut cancel) = watch::channel(false);
        // 探测一个永远为空的目录 → 必然判定停滞。
        let stall = StallWatch::new(
            vec![dir.path().join("never-grows")],
            Duration::from_millis(80),
            Duration::from_millis(10),
        );
        let error = tokio::time::timeout(
            Duration::from_secs(20),
            run_command(
                "hf_download",
                &mut sleeper(),
                &mut cancel,
                &log,
                Some(stall),
            ),
        )
        .await
        .expect("看门狗必须在超时前介入")
        .expect_err("停滞应报错而不是成功");
        assert!(
            error.starts_with(STALLED_PREFIX),
            "必须是可重试的停滞错误，得到 {error}"
        );
    }

    #[tokio::test]
    async fn cancel_stops_a_running_command() {
        let dir = tempfile::tempdir().unwrap();
        let log = log_handle(&dir);
        let (tx, mut cancel) = watch::channel(false);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            let _ = tx.send(true);
        });
        let error = tokio::time::timeout(
            Duration::from_secs(20),
            run_command("uv_sync", &mut sleeper(), &mut cancel, &log, None),
        )
        .await
        .expect("取消必须及时生效")
        .expect_err("取消应报错");
        assert_eq!(error, "AI_RUNTIME_JOB_CANCELLED");
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "command_group_tests.rs"]
mod group_tests;
