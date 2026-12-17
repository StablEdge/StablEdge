//! 远端日志文件：在已有的 SSH 连接上开一条 exec 通道跑 `tail -n 0 -F`，文件不拉回本机。
//!
//! 连接断了报 `disconnected`，每 [`RECONNECT_EVERY_SECS`] 秒重连一次，接上后从那一刻往后读，
//! 断开期间写的行不补。远端没有 `tail`、或 tail 自己退出了，按目标没了结束盯梢。

use super::file_tail::{self, MAX_BYTES_PER_TICK};
use super::file_watch::{FocusFileState, Pump, TICK};
use super::log_scan::truncate;
use super::watch::FocusStopReason;
use crate::remote::ConnectionManager;
use russh::client::Msg;
use russh::{Channel, ChannelMsg};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
#[cfg(feature = "gui")]
use tauri::Runtime;
use tokio::time::MissedTickBehavior;

const RECONNECT_EVERY_SECS: u32 = 10;
const PEEK_TIMEOUT: Duration = Duration::from_secs(15);
const STDERR_MAX_CHARS: usize = 300;
const DROPPED_MESSAGE: &str = "SSH 连接断了，重连后自动续上";

enum Follow {
    Stopped,
    Exited(u32, String),
    Dropped,
}

pub(super) async fn run<R: Runtime>(
    pump: &mut Pump<'_, R>,
    remote: &ConnectionManager,
    profile_id: &str,
    path: &str,
    stop: &AtomicBool,
) -> (FocusStopReason, String) {
    loop {
        if stop.load(Ordering::SeqCst) {
            return (FocusStopReason::Requested, String::new());
        }
        match open_tail(remote, profile_id, path).await {
            Ok(channel) => {
                pump.set_state(FocusFileState::Live, "");
                match follow(pump, channel, stop).await {
                    Follow::Stopped => return (FocusStopReason::Requested, String::new()),
                    Follow::Exited(code, stderr) => {
                        let detail = if stderr.is_empty() {
                            format!("退出码 {code}")
                        } else {
                            stderr
                        };
                        return (
                            FocusStopReason::TargetGone,
                            format!("远端 tail 退出了：{detail}"),
                        );
                    }
                    Follow::Dropped => {
                        pump.set_state(FocusFileState::Disconnected, DROPPED_MESSAGE)
                    }
                }
            }
            Err(message) => pump.set_state(FocusFileState::Disconnected, message),
        }
        for _ in 0..RECONNECT_EVERY_SECS {
            if stop.load(Ordering::SeqCst) {
                return (FocusStopReason::Requested, String::new());
            }
            pump.tick();
            tokio::time::sleep(TICK).await;
        }
    }
}

async fn open_tail(
    remote: &ConnectionManager,
    profile_id: &str,
    path: &str,
) -> Result<Channel<Msg>, String> {
    let session = remote
        .session(profile_id)
        .await
        .map_err(|error| error.message)?;
    let channel = match session.open_channel().await {
        Ok(channel) => channel,
        Err(error) => {
            // 开不了通道多半是连接已经死了：作废缓存，下次重连。
            remote.invalidate(profile_id).await;
            return Err(error.message);
        }
    };
    channel
        .exec(true, file_tail::remote_tail_command(path))
        .await
        .map_err(|error| error.to_string())?;
    Ok(channel)
}

/// tail 的 stderr：文件不见了 / 又出现了，转成状态。
fn stderr_state(line: &str) -> Option<FocusFileState> {
    let lower = line.to_lowercase();
    if lower.contains("appeared") || lower.contains("following new file") {
        Some(FocusFileState::Live)
    } else if lower.contains("cannot open") || lower.contains("inaccessible") {
        Some(FocusFileState::Waiting)
    } else {
        None
    }
}

async fn follow<R: Runtime>(
    pump: &mut Pump<'_, R>,
    mut channel: Channel<Msg>,
    stop: &AtomicBool,
) -> Follow {
    let mut buf: Vec<u8> = Vec::new();
    let mut skipped = 0u64;
    let mut stderr = String::new();
    let mut exit = None;
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            msg = channel.wait() => match msg {
                Some(ChannelMsg::Data { data }) => {
                    if (buf.len() as u64) < MAX_BYTES_PER_TICK {
                        buf.extend_from_slice(&data);
                    } else {
                        skipped += data.len() as u64;
                    }
                }
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    let text = String::from_utf8_lossy(&data);
                    if let Some(line) = text.lines().rev().find(|l| !l.trim().is_empty()) {
                        stderr = truncate(line.trim(), STDERR_MAX_CHARS);
                        if let Some(state) = stderr_state(&stderr) {
                            let message = if state == FocusFileState::Live { "" } else { stderr.as_str() };
                            pump.set_state(state, message);
                        }
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => exit = Some(exit_status),
                Some(_) => {}
                None => break,
            },
            _ = ticker.tick() => {
                if stop.load(Ordering::SeqCst) {
                    let _ = channel.close().await;
                    return Follow::Stopped;
                }
                let end = take_until(&buf);
                let lines: Vec<u8> = buf.drain(..end).collect();
                pump.feed(&String::from_utf8_lossy(&lines), std::mem::take(&mut skipped));
                pump.tick();
            }
        }
    }
    let end = take_until(&buf);
    pump.feed(&String::from_utf8_lossy(&buf[..end]), skipped);
    match exit {
        Some(code) => Follow::Exited(code, stderr),
        None => Follow::Dropped,
    }
}

/// 收到最后一个换行为止；攒满上限还没换行就整段收下。
fn take_until(buf: &[u8]) -> usize {
    match buf.iter().rposition(|b| *b == b'\n') {
        Some(i) => i + 1,
        None if buf.len() as u64 >= MAX_BYTES_PER_TICK => buf.len(),
        None => 0,
    }
}

/// 远端文件最后几行（未脱敏）。
pub(super) async fn peek(
    remote: &ConnectionManager,
    profile_id: &str,
    path: &str,
    lines: usize,
) -> Result<String, String> {
    let session = remote
        .session(profile_id)
        .await
        .map_err(|error| error.message)?;
    let command = file_tail::remote_peek_command(path, lines);
    let output = tokio::time::timeout(PEEK_TIMEOUT, crate::remote::exec::run(&session, &command))
        .await
        .map_err(|_| "读远端文件超时了".to_owned())?
        .map_err(|error| error.message)?;
    if output.exit_code != 0 {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let reason = stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
        return Err(format!(
            "读不了远端文件：{}",
            truncate(reason.trim(), STDERR_MAX_CHARS)
        ));
    }
    Ok(file_tail::last_lines(
        &String::from_utf8_lossy(&output.stdout),
        lines,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_stderr_maps_to_file_states() {
        assert_eq!(
            stderr_state(
                "tail: cannot open '/var/log/app.log' for reading: No such file or directory"
            ),
            Some(FocusFileState::Waiting)
        );
        assert_eq!(
            stderr_state("tail: '/var/log/app.log' has appeared;  following new file"),
            Some(FocusFileState::Live)
        );
        assert_eq!(stderr_state("tail: /var/log/app.log: file truncated"), None);
    }

    #[test]
    fn only_complete_lines_are_taken() {
        assert_eq!(take_until(b"a\nb\nhal"), 4);
        assert_eq!(take_until(b"half"), 0);
    }
}
