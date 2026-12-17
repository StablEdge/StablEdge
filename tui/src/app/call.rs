//! 同步请求：发出去之后边等应答边照常处理推送、重画（从 `app/mod.rs` 拆出）。

use crossterm::event::Event;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

use super::{App, SECOND};
use crate::msg::{Msg, RemoteError, TIMED_OUT};
use crate::protocol::secret_methods;

impl App {
    /// 发请求并等它的应答；等的时候推送照常处理、照常重画，键盘留到之后。
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, RemoteError> {
        self.call_within(method, params, None)
    }

    /// 同 [`App::call`]，最多等 `limit`：到点返回错误码 [`TIMED_OUT`]（应答晚到时主循环认不出，丢掉）。
    pub fn call_within(
        &mut self,
        method: &str,
        mut params: Value,
        limit: Option<Duration>,
    ) -> Result<Value, RemoteError> {
        let deadline = limit.map(|limit| Instant::now() + limit);
        // 断线（重连中）时不往旧连接上写。
        let disconnected = self.disconnected;
        let Some(bridge) = self.bridge.as_mut().filter(|_| !disconnected) else {
            // 没发出去也要清零（K-ZERO）；发出去的由 `Bridge::request` 清。
            if secret_methods::is_sensitive(method) {
                secret_methods::scrub(&mut params);
            }
            return Err(RemoteError {
                message: t!("tui:common.notConnected"),
                ..RemoteError::default()
            });
        };
        let id = bridge
            .request(method, params)
            .map_err(|message| RemoteError {
                message,
                ..RemoteError::default()
            })?;
        self.dirty = true;
        self.draw_if_due();
        loop {
            // 等的时候处理推送可能就地再发一条请求（例如 `threads_changed` 重拉）：内层等自己的
            // 应答时，本条的应答先到、被放进 backlog。每圈先从 backlog 里认领，否则永远等不到。
            if let Some(result) = take_reply(&mut self.backlog, id) {
                self.dirty = true;
                return result;
            }
            // 内层请求等到了断开（`on_disconnected` 已处理），外层不会再收到第二个断开。
            if self.disconnected {
                return Err(RemoteError {
                    message: t!("tui:common.disconnected"),
                    ..RemoteError::default()
                });
            }
            let mut wait = self.wait_time().unwrap_or(SECOND);
            if let Some(deadline) = deadline {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(RemoteError {
                        code: TIMED_OUT.to_owned(),
                        message: t!("tui:common.timedOut"),
                        ..RemoteError::default()
                    });
                }
                wait = wait.min(left);
            }
            let msg = match self.rx.recv_timeout(wait) {
                Ok(msg) => msg,
                Err(RecvTimeoutError::Timeout) => {
                    self.dirty = true;
                    self.draw_if_due();
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => Msg::Disconnected,
            };
            match msg {
                Msg::Reply { id: got, result } if got == id => {
                    // 等的时候画过的帧把 dirty 清了；拿到应答后调用方马上改状态，必须重画，
                    // 否则主循环在没有动画时会一直阻塞等消息、屏幕停在「正在…」。
                    self.dirty = true;
                    return result;
                }
                // 等应答时窗口变了也马上按新大小画，不排到之后。
                Msg::Input(Event::Resize(..)) => self.on_resize(),
                Msg::Event { name, data } => {
                    self.dirty = true;
                    self.on_event(&name, data);
                }
                closed @ (Msg::Disconnected | Msg::BridgeClosed) => {
                    if matches!(closed, Msg::BridgeClosed) {
                        self.on_bridge_closed();
                    } else {
                        self.on_disconnected();
                    }
                    self.dirty = true;
                    return Err(RemoteError {
                        message: t!("tui:common.disconnected"),
                        ..RemoteError::default()
                    });
                }
                other => self.backlog.push_back(other),
            }
            self.draw_if_due();
        }
    }
}

/// 从积压里取走编号为 `id` 的应答（嵌套请求替外层收下的）；没有就原样不动。
fn take_reply(backlog: &mut VecDeque<Msg>, id: u64) -> Option<Result<Value, RemoteError>> {
    let at = backlog
        .iter()
        .position(|msg| matches!(msg, Msg::Reply { id: got, .. } if *got == id))?;
    match backlog.remove(at) {
        Some(Msg::Reply { result, .. }) => Some(result),
        _ => None,
    }
}

#[cfg(test)]
#[path = "call_tests.rs"]
mod tests;
