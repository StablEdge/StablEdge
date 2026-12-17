//! SSH channel 后端：经 [`ConnectionManager`] 复用的 russh 会话开 pty channel，
//! 泵任务把远端输出写回 [`SessionShared`]，控制面实现 [`TerminalBackend`]。
//!
//! 两阶段构造与本地后端对齐：[`spawn`] 建连 + 开 channel + 请求 pty/shell
//! （可失败，manager 借此把结构化错误抛给调用方），[`SshLaunch::attach`]
//! 起泵任务并交出控制柄。控制面（write/resize/kill）经无界队列转交泵任务，
//! 保持 [`TerminalBackend`] trait 的同步签名。

use super::backend::TerminalBackend;
use super::constants::SSH_TERM_TYPE;
use super::session::{append_output_async, finish_session_async, SessionShared};
use super::types::TerminalStatus;
use crate::remote::ConnectionManager;
use crate::security::error::SecurityError;
use russh::client::Msg;
use russh::{Channel, ChannelMsg};
use std::sync::Arc;
use tokio::sync::mpsc;

fn ssh_err(op: &str, e: &crate::remote::RemoteError) -> SecurityError {
    SecurityError::Validation(format!("{op}: {} ({})", e.message, e.code))
}

/// 已完成 pty/shell 请求、尚未挂泵任务的 SSH 后端半成品。
pub(super) struct SshLaunch {
    profile_id: String,
    channel: Channel<Msg>,
}

/// 建连（懒复用）并在新 channel 上请求 pty + shell（阶段一）。
pub(super) async fn spawn(
    remote: &ConnectionManager,
    profile_id: &str,
    rows: u16,
    cols: u16,
) -> Result<SshLaunch, SecurityError> {
    let session = remote
        .session(profile_id)
        .await
        .map_err(|e| ssh_err("ssh session", &e))?;
    let channel = session
        .open_channel()
        .await
        .map_err(|e| ssh_err("ssh channel", &e))?;
    channel
        .request_pty(
            true,
            SSH_TERM_TYPE,
            u32::from(cols),
            u32::from(rows),
            0,
            0,
            &[],
        )
        .await
        .map_err(|e| SecurityError::Validation(format!("ssh request pty failed: {e}")))?;
    channel
        .request_shell(true)
        .await
        .map_err(|e| SecurityError::Validation(format!("ssh request shell failed: {e}")))?;
    Ok(SshLaunch {
        profile_id: profile_id.to_string(),
        channel,
    })
}

/// 泵任务的入向控制命令（write/resize/kill 的异步转交形态）。
enum Control {
    Input(Vec<u8>),
    Resize { rows: u16, cols: u16 },
    Kill,
}

impl SshLaunch {
    /// 起泵任务、写入 bootstrap，交出后端控制柄（阶段二）。
    pub(super) fn attach(
        self,
        shared: Arc<SessionShared>,
        bootstrap: String,
    ) -> Box<dyn TerminalBackend> {
        let (tx, rx) = mpsc::unbounded_channel::<Control>();
        if !bootstrap.is_empty() {
            let _ = tx.send(Control::Input(bootstrap.into_bytes()));
        }
        tokio::spawn(pump(self.profile_id, self.channel, shared, rx));
        Box::new(SshChannelBackend { tx })
    }
}

/// 单任务泵：channel 消息与控制命令都在这里串行处理，channel 不跨任务共享。
async fn pump(
    profile_id: String,
    channel: Channel<Msg>,
    shared: Arc<SessionShared>,
    mut rx: mpsc::UnboundedReceiver<Control>,
) {
    let (mut read_half, write_half) = channel.split();
    let mut exit_code: Option<i32> = None;
    let mut killed = false;
    // 控制柄随 SessionEntry 移除后 rx 关闭；置 false 停止轮询该分支，
    // 只等远端收尾，避免 select 忙转。
    let mut rx_open = true;
    loop {
        tokio::select! {
            msg = read_half.wait() => match msg {
                Some(ChannelMsg::Data { data }) => append_output_async(&shared, &data).await,
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    append_output_async(&shared, &data).await;
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    exit_code = Some(exit_status as i32);
                }
                Some(_) => {}
                None => break,
            },
            cmd = rx.recv(), if rx_open => match cmd {
                Some(Control::Input(bytes)) => {
                    let _ = write_half.data_bytes(bytes).await;
                }
                Some(Control::Resize { rows, cols }) => {
                    let _ = write_half
                        .window_change(u32::from(cols), u32::from(rows), 0, 0)
                        .await;
                }
                Some(Control::Kill) => {
                    killed = true;
                    let _ = write_half.close().await;
                }
                None => rx_open = false,
            },
        }
    }
    // 终态判定：kill 请求过 → Killed；远端报过 exit status → Exited；
    // channel 无 exit status 直接断掉（连接层故障）→ Failed。
    let status = if killed {
        TerminalStatus::Killed
    } else if exit_code.is_some() {
        TerminalStatus::Exited
    } else {
        TerminalStatus::Failed
    };
    tracing::debug!(profile_id = %profile_id, ?status, "ssh terminal channel closed");
    finish_session_async(&shared, status, exit_code).await;
}

/// SSH 后端控制柄：全部命令转交泵任务。
struct SshChannelBackend {
    tx: mpsc::UnboundedSender<Control>,
}

impl TerminalBackend for SshChannelBackend {
    fn write(&self, bytes: &[u8]) -> Result<(), SecurityError> {
        self.tx
            .send(Control::Input(bytes.to_vec()))
            .map_err(|_| SecurityError::Validation("ssh terminal channel is closed".into()))
    }

    fn resize(&self, rows: u16, cols: u16) {
        let _ = self.tx.send(Control::Resize { rows, cols });
    }

    fn kill(&self) {
        let _ = self.tx.send(Control::Kill);
    }
}
