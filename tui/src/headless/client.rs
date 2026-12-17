//! 桥行客户端：同步写、一条读线程读。请求号整数递增；宿主的每一行拆成 [`HostFrame`]（应答 / 推送），
//! 经调用方给的映射送进调用方自己的通道，这样 acp 能把 IDE 的 stdin 行、Ctrl+C 和宿主帧放进同一个
//! 主循环。等某个应答时（[`Pump::call`]）别的东西先存进待办队列，之后按到达顺序取出。
//!
//! 不依赖 `msg.rs` 的主循环消息和 crossterm；错误对象沿用 [`RemoteError`]（[`parse_reply`] 同一份解析）。

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::bridge::parse_reply;
use crate::msg::RemoteError;
use crate::protocol::secret_methods;

const NEWLINE: u8 = b'\n';
const EVENT_FIELD: &str = "event";
const DATA_FIELD: &str = "data";

/// 宿主发来的一行。
#[derive(Debug)]
pub enum HostFrame {
    Reply {
        id: u64,
        result: Result<Value, RemoteError>,
    },
    Event {
        name: String,
        data: Value,
    },
    /// 连接断了：`io_error` 为假是宿主正常关了连接（退出、重启）。读线程送完这一条就结束。
    Closed {
        io_error: bool,
    },
}

impl HostFrame {
    /// 一行 JSON → 帧；既不是推送也不是应答（坏行）时 `None`，调用方丢掉。
    pub fn parse(line: &[u8]) -> Option<Self> {
        let value: Value = serde_json::from_slice(line).ok()?;
        if let Some(name) = value.get(EVENT_FIELD).and_then(Value::as_str) {
            let data = value.get(DATA_FIELD).cloned().unwrap_or(Value::Null);
            return Some(Self::Event {
                name: name.to_owned(),
                data,
            });
        }
        parse_reply(&value).map(|(id, result)| Self::Reply { id, result })
    }
}

/// 调用方通道里的东西：能装下宿主帧，也能认出其中的宿主帧（[`Pump::call`] 要据此找应答）。
pub trait Inbound: Sized {
    fn from_host(frame: HostFrame) -> Self;
    /// 是宿主帧就交出来，不是就原样还回去。
    fn into_host(self) -> Result<HostFrame, Self>;
}

impl Inbound for HostFrame {
    fn from_host(frame: HostFrame) -> Self {
        frame
    }

    fn into_host(self) -> Result<HostFrame, Self> {
        Ok(self)
    }
}

/// 写一侧：请求号从 1 起（`hello` 用了 0）。
pub struct HostClient {
    stream: TcpStream,
    next_id: u64,
}

impl HostClient {
    pub(crate) fn new(stream: TcpStream) -> Self {
        Self { stream, next_id: 1 }
    }

    /// 发一个请求，返回请求号。整行一次写完；敏感方法的 `params` 写完清零。
    pub fn send(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut line = json!({"id": id, "method": method, "params": params});
        let encoded = serde_json::to_vec(&line).map(zeroize::Zeroizing::new);
        if secret_methods::is_sensitive(method) {
            secret_methods::scrub(&mut line);
        }
        let mut bytes = encoded.map_err(|error| error.to_string())?;
        bytes.push(NEWLINE);
        (&self.stream)
            .write_all(&bytes)
            .map_err(|error| error.to_string())?;
        Ok(id)
    }

    /// 关掉连接：宿主按现有规则中止这条连接起的所有轮次。
    pub fn close(&self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

/// 起读线程：每行拆成 [`HostFrame`] 用 `T::from_host` 包好送进 `tx`；读完或读错送一条 `Closed`。
pub(crate) fn spawn_reader<T>(reader: BufReader<TcpStream>, tx: Sender<T>)
where
    T: Inbound + Send + 'static,
{
    std::thread::spawn(move || {
        let mut reader = reader;
        loop {
            let mut buf = Vec::new();
            let io_error = match reader.read_until(NEWLINE, &mut buf) {
                Ok(0) => false,
                Err(_) => true,
                Ok(_) => {
                    let Some(frame) = HostFrame::parse(&buf) else {
                        continue;
                    };
                    if tx.send(T::from_host(frame)).is_err() {
                        return;
                    }
                    continue;
                }
            };
            let _ = tx.send(T::from_host(HostFrame::Closed { io_error }));
            return;
        }
    });
}

/// 等应答时怎么没等到。
#[derive(Debug, PartialEq)]
pub enum CallError {
    /// 宿主回了错误。
    Remote(RemoteError),
    /// 写不出去，或等的时候连接断了（`io_error` 同 [`HostFrame::Closed`]）。
    Lost { io_error: bool },
    /// 到了调用方给的期限。
    Timeout,
}

/// 调用方通道的读一侧，加上等应答时先存下的东西。
pub struct Pump<T> {
    rx: Receiver<T>,
    backlog: VecDeque<T>,
    /// 连接已经断了（`Closed` 已经交给调用方或存进了待办）。
    lost: Option<bool>,
}

impl<T: Inbound> Pump<T> {
    pub fn new(rx: Receiver<T>) -> Self {
        Self {
            rx,
            backlog: VecDeque::new(),
            lost: None,
        }
    }

    /// 下一件事：先取待办，再等通道。所有发送方都没了时 `None`。
    pub fn next(&mut self) -> Option<T> {
        self.backlog.pop_front().or_else(|| self.rx.recv().ok())
    }

    /// 同 [`Pump::next`]，最多等 `timeout`；到时 `Err(true)`，通道没了 `Err(false)`。
    pub fn next_within(&mut self, timeout: Duration) -> Result<T, bool> {
        if let Some(item) = self.backlog.pop_front() {
            return Ok(item);
        }
        self.rx.recv_timeout(timeout).map_err(|error| match error {
            RecvTimeoutError::Timeout => true,
            RecvTimeoutError::Disconnected => false,
        })
    }

    /// 发请求并等它的应答；等的期间别的东西按到达顺序存进待办。`deadline` 为 `None` 时不限时。
    pub fn call(
        &mut self,
        client: &mut HostClient,
        method: &str,
        params: Value,
        deadline: Option<Instant>,
    ) -> Result<Value, CallError> {
        if let Some(io_error) = self.lost {
            return Err(CallError::Lost { io_error });
        }
        let id = client
            .send(method, params)
            .map_err(|_| CallError::Lost { io_error: true })?;
        loop {
            let item = match deadline {
                None => self
                    .rx
                    .recv()
                    .map_err(|_| CallError::Lost { io_error: false })?,
                Some(at) => {
                    let left = at.saturating_duration_since(Instant::now());
                    self.rx.recv_timeout(left).map_err(|error| match error {
                        RecvTimeoutError::Timeout => CallError::Timeout,
                        RecvTimeoutError::Disconnected => CallError::Lost { io_error: false },
                    })?
                }
            };
            match item.into_host() {
                Ok(HostFrame::Reply { id: got, result }) if got == id => {
                    return result.map_err(CallError::Remote);
                }
                Ok(HostFrame::Closed { io_error }) => {
                    self.lost = Some(io_error);
                    self.backlog
                        .push_back(T::from_host(HostFrame::Closed { io_error }));
                    return Err(CallError::Lost { io_error });
                }
                Ok(frame) => self.backlog.push_back(T::from_host(frame)),
                Err(other) => self.backlog.push_back(other),
            }
        }
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
