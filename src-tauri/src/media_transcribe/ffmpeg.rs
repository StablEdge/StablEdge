//! 运行随包的 ffmpeg：定位、受控启动、进度看门狗、截取 stderr。
//!
//! - 只用安装目录里的 `ffmpeg/ffmpeg.exe`（自编的 LGPL 精简版），不回退系统 PATH：系统里的
//!   ffmpeg 版本、许可、组件都不可控。
//! - 子进程清空环境变量（只留 `SystemRoot`，`TEMP` / `TMP` 指向任务临时目录），不弹窗口，
//!   收编进宿主 Job（宿主退出时一并结束），`kill_on_drop`：调用方的 future 被丢弃（用户停止
//!   本轮）时 ffmpeg 随之结束。
//! - `-progress pipe:1` 的 `out_time_us` 在 [`FFMPEG_STALL_TIMEOUT`] 内不前进就判定卡住；另有
//!   总时限。stderr 只保留开头和结尾各一段供解析，不进日志（里面有文件名和元数据）。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::time::Instant;

use super::constants::{
    FFMPEG_ENV_KEEP, FFMPEG_ENV_TEMP, FFMPEG_STALL_TIMEOUT, FFMPEG_STDERR_HEAD_BYTES,
    FFMPEG_STDERR_TAIL_BYTES,
};
use crate::process::host_job::{spawn_adopted, KIND_MEDIA_FFMPEG};

const PROGRESS_OUT_TIME_KEY: &str = "out_time_us=";
const STDERR_READ_CHUNK: usize = 8 * 1024;

/// 随包 ffmpeg 存在才返回路径（布局和查找顺序见 [`crate::runtime_bin::resolve_ffmpeg`]）。
pub(crate) fn resolve_ffmpeg(resource_dir: &Path) -> Option<PathBuf> {
    let located = crate::runtime_bin::resolve_ffmpeg(resource_dir);
    let exe = crate::runtime_bin::strip_verbatim_prefix(located);
    exe.is_file().then_some(exe)
}

/// 一次运行的结果；退出码非零也算 `Ok`，由调用方结合 stderr 判断原因。
#[derive(Debug)]
pub(crate) struct FfmpegOutput {
    pub success: bool,
    pub stderr_head: String,
    pub stderr_tail: String,
    /// `-progress` 报告的最后处理位置。
    pub last_out_time: Option<Duration>,
}

#[derive(Debug)]
pub(crate) enum FfmpegError {
    Spawn(std::io::Error),
    Io(std::io::Error),
    /// 进度在看门狗时限内没有前进。
    Stalled,
    /// 超过总时限。
    TimedOut,
}

/// 运行 ffmpeg 直到退出；`total` 是总时限。
pub(crate) async fn run(
    exe: &Path,
    args: &[OsString],
    temp_dir: &Path,
    total: Duration,
) -> Result<FfmpegOutput, FfmpegError> {
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args).env_clear();
    for key in FFMPEG_ENV_KEEP {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    for key in FFMPEG_ENV_TEMP {
        cmd.env(key, temp_dir);
    }
    cmd.current_dir(temp_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut cmd);
    let mut child = spawn_adopted(&mut cmd, KIND_MEDIA_FFMPEG).map_err(FfmpegError::Spawn)?;

    let stderr_task = child
        .stderr
        .take()
        .map(|err| tokio::spawn(collect_stderr(err)));
    let watched = match child.stdout.take() {
        Some(out) => watch_progress(out, Instant::now() + total, FFMPEG_STALL_TIMEOUT).await,
        None => Ok(None),
    };
    let last_out_time = match watched {
        Ok(last) => last,
        Err(error) => {
            let _ = child.kill().await;
            return Err(error);
        }
    };
    let status = child.wait().await.map_err(FfmpegError::Io)?;
    let (stderr_head, stderr_tail) = match stderr_task {
        Some(task) => task.await.unwrap_or_default(),
        None => (String::new(), String::new()),
    };
    Ok(FfmpegOutput {
        success: status.success(),
        stderr_head,
        stderr_tail,
        last_out_time,
    })
}

/// 读进度直到 stdout 关闭（进程退出）；超时或卡住时返回错误。
async fn watch_progress(
    stdout: impl AsyncRead + Unpin,
    deadline: Instant,
    stall_timeout: Duration,
) -> Result<Option<Duration>, FfmpegError> {
    let mut lines = BufReader::new(stdout).lines();
    let mut last_out_time: Option<Duration> = None;
    let mut last_advance = Instant::now();
    loop {
        let stall_at = last_advance + stall_timeout;
        let wake = stall_at.min(deadline);
        tokio::select! {
            line = lines.next_line() => match line.map_err(FfmpegError::Io)? {
                Some(line) => {
                    if let Some(at) = parse_out_time(&line) {
                        if last_out_time.is_none_or(|prev| at > prev) {
                            last_out_time = Some(at);
                            last_advance = Instant::now();
                        }
                    }
                }
                None => return Ok(last_out_time),
            },
            _ = tokio::time::sleep_until(wake) => {
                return Err(if Instant::now() >= deadline {
                    FfmpegError::TimedOut
                } else {
                    FfmpegError::Stalled
                });
            }
        }
    }
}

/// `out_time_us=12345678` → 12.345678 秒；`N/A` 和负数忽略。
fn parse_out_time(line: &str) -> Option<Duration> {
    let micros: u64 = line
        .trim()
        .strip_prefix(PROGRESS_OUT_TIME_KEY)?
        .parse()
        .ok()?;
    Some(Duration::from_micros(micros))
}

/// 保留 stderr 开头 [`FFMPEG_STDERR_HEAD_BYTES`] 和结尾 [`FFMPEG_STDERR_TAIL_BYTES`]。
async fn collect_stderr(mut stderr: impl AsyncRead + Unpin) -> (String, String) {
    let mut head: Vec<u8> = Vec::new();
    let mut tail: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; STDERR_READ_CHUNK];
    while let Ok(read) = stderr.read(&mut buf).await {
        if read == 0 {
            break;
        }
        let chunk = &buf[..read];
        let room = FFMPEG_STDERR_HEAD_BYTES.saturating_sub(head.len());
        head.extend_from_slice(&chunk[..room.min(read)]);
        tail.extend_from_slice(chunk);
        if tail.len() > FFMPEG_STDERR_TAIL_BYTES * 2 {
            tail.drain(..tail.len() - FFMPEG_STDERR_TAIL_BYTES);
        }
    }
    if tail.len() > FFMPEG_STDERR_TAIL_BYTES {
        tail.drain(..tail.len() - FFMPEG_STDERR_TAIL_BYTES);
    }
    (
        String::from_utf8_lossy(&head).into_owned(),
        String::from_utf8_lossy(&tail).into_owned(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn out_time_parsing() {
        assert_eq!(
            parse_out_time("out_time_us=1500000"),
            Some(Duration::from_millis(1_500))
        );
        assert_eq!(parse_out_time("out_time_us=N/A"), None);
        assert_eq!(parse_out_time("out_time_us=-5"), None);
        assert_eq!(parse_out_time("progress=continue"), None);
    }

    /// Linux 上 ffmpeg 要自立进程组。拿 `sh` 当 ffmpeg，让它把自己的进程组写到 stderr。
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn ffmpeg_runs_in_its_own_process_group() {
        use crate::process::host_job::group_probe;

        let temp = tempfile::tempdir().unwrap();
        let script = format!("{{ {}; }} 1>&2", group_probe::SCRIPT);
        let args = [OsString::from("-c"), OsString::from(script)];
        let output = run(
            Path::new("/bin/sh"),
            &args,
            temp.path(),
            Duration::from_secs(20),
        )
        .await
        .expect("run");
        assert!(output.success, "stderr: {}", output.stderr_head);
        assert!(group_probe::output_shows_group_leader(&output.stderr_head));
    }

    #[test]
    fn missing_bundled_ffmpeg_resolves_to_none() {
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(resolve_ffmpeg(empty.path()), None);
    }

    #[tokio::test]
    async fn stderr_keeps_head_and_bounded_tail() {
        let big = vec![b'x'; FFMPEG_STDERR_TAIL_BYTES * 3];
        let (head, tail) = collect_stderr(&big[..]).await;
        assert_eq!(head.len(), FFMPEG_STDERR_HEAD_BYTES);
        assert_eq!(tail.len(), FFMPEG_STDERR_TAIL_BYTES);
    }

    #[tokio::test]
    async fn progress_ends_with_last_out_time_when_stdout_closes() {
        let input = b"out_time_us=1000000\nprogress=continue\nout_time_us=2000000\nprogress=end\n";
        let deadline = Instant::now() + Duration::from_secs(5);
        let last = watch_progress(&input[..], deadline, FFMPEG_STALL_TIMEOUT)
            .await
            .unwrap();
        assert_eq!(last, Some(Duration::from_secs(2)));
    }

    const TEST_STALL: Duration = Duration::from_millis(50);

    #[tokio::test]
    async fn silent_progress_is_reported_as_stalled() {
        let (_writer, reader) = tokio::io::duplex(64);
        let deadline = Instant::now() + TEST_STALL * 20;
        let result = watch_progress(reader, deadline, TEST_STALL).await;
        assert!(matches!(result, Err(FfmpegError::Stalled)));
    }

    #[tokio::test]
    async fn total_deadline_wins_over_stall() {
        let (_writer, reader) = tokio::io::duplex(64);
        let deadline = Instant::now() + TEST_STALL / 2;
        let result = watch_progress(reader, deadline, TEST_STALL).await;
        assert!(matches!(result, Err(FfmpegError::TimedOut)));
    }
}
