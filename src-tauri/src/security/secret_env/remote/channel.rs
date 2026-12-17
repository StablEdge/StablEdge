//! 带 stdin 的 SSH exec：先等远端接受 exec 请求，再把包装输入写进 stdin 并发 EOF，
//! 之后收集输出直到通道关闭。通道抽象成 [`ExecChannel`]，单测用替身验证顺序与打码，
//! 生产实现包 russh 的 session channel。

use super::wrap::WrapPlan;
use crate::remote::codes;
use crate::remote::constants::EXEC_OUTPUT_MAX_BYTES;
use crate::remote::exec::ExecOutput;
use crate::remote::RemoteError;
use crate::security::exec_live::{LiveSink, LiveStream};
use russh::client::Msg;
use russh::{Channel, ChannelMsg};
use std::future::Future;

/// 远端没报退出码就关闭通道时的占位（与 [`crate::remote::exec::run`] 一致）。
const EXIT_UNKNOWN: i32 = -1;

/// 通道上收到的、本模块关心的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelEvent {
    /// 远端接受了 exec 请求（`want_reply` 的成功回复）。
    Started,
    /// 远端拒绝了 exec 请求。
    Rejected,
    Stdout(Vec<u8>),
    Stderr(Vec<u8>),
    Exit(i32),
}

/// 一条一次性的 exec 通道。
pub trait ExecChannel: Send {
    fn exec(&mut self, command: &str) -> impl Future<Output = Result<(), RemoteError>> + Send;
    fn send_stdin(
        &mut self,
        bytes: Vec<u8>,
    ) -> impl Future<Output = Result<(), RemoteError>> + Send;
    fn eof(&mut self) -> impl Future<Output = Result<(), RemoteError>> + Send;
    /// 下一个事件；通道关闭时为 `None`。
    fn next(&mut self) -> impl Future<Output = Option<ChannelEvent>> + Send;
}

fn disconnected(op: &str, error: impl std::fmt::Display) -> RemoteError {
    RemoteError::transient(codes::SSH_DISCONNECTED, format!("{op}: {error}"))
}

impl ExecChannel for Channel<Msg> {
    async fn exec(&mut self, command: &str) -> Result<(), RemoteError> {
        Channel::exec(self, true, command)
            .await
            .map_err(|e| disconnected("exec", e))
    }

    async fn send_stdin(&mut self, bytes: Vec<u8>) -> Result<(), RemoteError> {
        self.data_bytes(bytes)
            .await
            .map_err(|e| disconnected("stdin", e))
    }

    async fn eof(&mut self) -> Result<(), RemoteError> {
        Channel::eof(self).await.map_err(|e| disconnected("eof", e))
    }

    async fn next(&mut self) -> Option<ChannelEvent> {
        loop {
            let event = match self.wait().await? {
                ChannelMsg::Success => ChannelEvent::Started,
                ChannelMsg::Failure => ChannelEvent::Rejected,
                ChannelMsg::Data { data } => ChannelEvent::Stdout(data.to_vec()),
                ChannelMsg::ExtendedData { data, .. } => ChannelEvent::Stderr(data.to_vec()),
                ChannelMsg::ExitStatus { exit_status } => ChannelEvent::Exit(exit_status as i32),
                _ => continue,
            };
            return Some(event);
        }
    }
}

fn append_capped(buf: &mut Vec<u8>, data: &[u8]) {
    let remaining = EXEC_OUTPUT_MAX_BYTES.saturating_sub(buf.len());
    buf.extend_from_slice(&data[..data.len().min(remaining)]);
}

#[derive(Default)]
struct Collected {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    exit_code: Option<i32>,
}

impl Collected {
    fn take(&mut self, event: ChannelEvent, live: Option<&LiveSink>) {
        match event {
            ChannelEvent::Stdout(data) => {
                if let Some(sink) = live {
                    sink.push(LiveStream::Stdout, &data);
                }
                append_capped(&mut self.stdout, &data);
            }
            ChannelEvent::Stderr(data) => {
                if let Some(sink) = live {
                    sink.push(LiveStream::Stderr, &data);
                }
                append_capped(&mut self.stderr, &data);
            }
            ChannelEvent::Exit(code) => self.exit_code = Some(code),
            ChannelEvent::Started | ChannelEvent::Rejected => {}
        }
    }

    fn finish(self) -> ExecOutput {
        ExecOutput {
            stdout: self.stdout,
            stderr: self.stderr,
            exit_code: self.exit_code.unwrap_or(EXIT_UNKNOWN),
        }
    }
}

/// 执行一次包装：exec → 等远端接受 → 写 stdin → EOF → 收集到通道关闭。
/// `live` 须已挂好 [`crate::security::secret_env::Masker`]：实时缓冲在入缓冲前打码。
/// 远端拒绝 exec 时不写 stdin，密钥不离开本机。
pub async fn run<C: ExecChannel>(
    channel: &mut C,
    plan: WrapPlan,
    live: Option<&LiveSink>,
) -> Result<ExecOutput, RemoteError> {
    channel.exec(&plan.exec).await?;
    let mut collected = Collected::default();
    loop {
        match channel.next().await {
            Some(ChannelEvent::Started) => break,
            Some(ChannelEvent::Rejected) => {
                return Err(RemoteError::new(
                    codes::SSH_DISCONNECTED,
                    "remote rejected the exec request",
                ))
            }
            Some(event) => collected.take(event, live),
            None => return Err(disconnected("exec", "channel closed before start")),
        }
    }
    channel.send_stdin(plan.stdin).await?;
    channel.eof().await?;
    while let Some(event) = channel.next().await {
        collected.take(event, live);
    }
    Ok(collected.finish())
}
