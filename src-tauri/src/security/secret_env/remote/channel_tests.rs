//! [`super::channel::run`] 的通道替身测试：exec 被接受前不送值、实时缓冲与最终输出打码。

use super::channel::{self, ChannelEvent, ExecChannel};
use super::wrap::{self, RemoteShell};
use crate::remote::RemoteError;
use crate::security::exec_live::{read_live, LiveSink};
use crate::security::secret_env::{Masker, SecretValue};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use std::collections::VecDeque;
use std::sync::Arc;

const SECRET: &str = "sk-remote-secret-value";

fn secret(name: &str, value: &str) -> SecretValue {
    SecretValue {
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

/// 通道替身：记录调用顺序，按脚本回放事件。
#[derive(Default)]
struct FakeChannel {
    calls: Vec<String>,
    stdin: Vec<u8>,
    before_start: VecDeque<ChannelEvent>,
    after_eof: VecDeque<ChannelEvent>,
    started: bool,
    eof: bool,
}

impl ExecChannel for FakeChannel {
    async fn exec(&mut self, command: &str) -> Result<(), RemoteError> {
        self.calls.push(format!("exec:{command}"));
        Ok(())
    }

    async fn send_stdin(&mut self, bytes: Vec<u8>) -> Result<(), RemoteError> {
        self.calls.push("stdin".into());
        self.stdin.extend(bytes);
        Ok(())
    }

    async fn eof(&mut self) -> Result<(), RemoteError> {
        self.calls.push("eof".into());
        self.eof = true;
        Ok(())
    }

    async fn next(&mut self) -> Option<ChannelEvent> {
        if !self.started {
            if let Some(event) = self.before_start.pop_front() {
                self.started = matches!(event, ChannelEvent::Started);
                return Some(event);
            }
            return None;
        }
        if self.eof {
            self.after_eof.pop_front()
        } else {
            None
        }
    }
}

fn plan() -> wrap::WrapPlan {
    wrap::build(
        RemoteShell::Posix,
        &[secret("API_KEY", SECRET)],
        "/srv",
        "echo $API_KEY",
    )
}

#[tokio::test]
async fn stdin_is_sent_only_after_exec_is_accepted() {
    let mut fake = FakeChannel {
        before_start: VecDeque::from([ChannelEvent::Started]),
        after_eof: VecDeque::from([
            ChannelEvent::Stdout(format!("{SECRET}\n").into_bytes()),
            ChannelEvent::Stderr(b"warn\n".to_vec()),
            ChannelEvent::Exit(3),
        ]),
        ..FakeChannel::default()
    };
    let out = channel::run(&mut fake, plan(), None).await.unwrap();
    assert_eq!(fake.calls.len(), 3);
    assert!(fake.calls[0].starts_with("exec:sh -c "));
    assert!(!fake.calls[0].contains(SECRET));
    assert_eq!(&fake.calls[1..], ["stdin", "eof"]);
    assert!(String::from_utf8_lossy(&fake.stdin).contains(&BASE64.encode(SECRET)));
    assert_eq!(out.exit_code, 3);
    assert_eq!(out.stderr, b"warn\n");
}

#[tokio::test]
async fn rejected_or_closed_exec_never_sends_the_values() {
    for before_start in [VecDeque::from([ChannelEvent::Rejected]), VecDeque::new()] {
        let mut fake = FakeChannel {
            before_start,
            ..FakeChannel::default()
        };
        assert!(channel::run(&mut fake, plan(), None).await.is_err());
        assert!(fake.stdin.is_empty());
        assert_eq!(fake.calls.len(), 1);
    }
}

#[tokio::test]
async fn live_buffer_and_final_output_are_masked() {
    let masker = Arc::new(Masker::new(&[secret("API_KEY", SECRET)]));
    let sink = LiveSink::open("t-remote-mask")
        .unwrap()
        .with_masker(masker.clone());
    let mut fake = FakeChannel {
        before_start: VecDeque::from([ChannelEvent::Started]),
        after_eof: VecDeque::from([
            ChannelEvent::Stdout(format!("token={SECRET}\n").into_bytes()),
            ChannelEvent::Exit(0),
        ]),
        ..FakeChannel::default()
    };
    let out = channel::run(&mut fake, plan(), Some(&sink)).await.unwrap();
    drop(sink);
    let live = read_live("t-remote-mask", 0, 0).await;
    let text: String = live.segments.iter().map(|s| s.text.as_str()).collect();
    assert!(
        !text.contains(SECRET) && text.contains("***API_KEY***"),
        "{text}"
    );
    let masked = masker.apply(&String::from_utf8_lossy(&out.stdout));
    assert_eq!(masked, "token=***API_KEY***\n");
}
