//! 一个 portal ScreenCast 会话：订着它的 `Closed`，drop 时调 `Session.Close`。

use std::pin::Pin;
use std::sync::{Mutex, PoisonError};

use futures_util::{FutureExt, StreamExt};
use zbus::blocking::Connection;
use zbus::proxy::SignalStream;
use zbus::zvariant::OwnedObjectPath;

use super::bus;
use super::wait::block_on;

pub(super) const DESTINATION: &str = "org.freedesktop.portal.Desktop";
const SESSION_IFACE: &str = "org.freedesktop.portal.Session";

/// drop 时系统那边的「正在共享屏幕」随之消失。
pub(super) struct Session {
    conn: Connection,
    path: OwnedObjectPath,
    /// `Closed` 信号流：用户在系统里点了停止共享，或者合成器那边结束了会话。
    /// 收到后置空，之后一直算关了。
    closed: Mutex<Option<Pin<Box<SignalStream<'static>>>>>,
}

impl Session {
    /// 在 `CreateSession` 回来后马上调：先订上 `Closed`，后面任何一步出错都靠 drop 关会话。
    pub(super) fn open(conn: &Connection, path: OwnedObjectPath) -> zbus::Result<Self> {
        let closed = {
            let session = bus::proxy(conn, DESTINATION, path.as_str(), SESSION_IFACE)?;
            // 阻塞 API 的信号迭代器只能阻塞着等；这里要的是取帧时不阻塞地看一眼，所以拿异步的流。
            block_on(session.inner().receive_signal("Closed"))?
        };
        Ok(Self {
            conn: conn.clone(),
            path,
            closed: Mutex::new(Some(Box::pin(closed))),
        })
    }

    pub(super) fn path(&self) -> &OwnedObjectPath {
        &self.path
    }

    /// 会话是否已被系统关掉；不阻塞，取帧时顺手看一眼。
    pub(super) fn is_closed(&self) -> bool {
        let mut closed = self.closed.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(signals) = closed.as_mut() else {
            return true;
        };
        // 收到 Closed，或者信号流结束（连接断了），都算关了；还没有动静时是 None。
        if StreamExt::next(signals).now_or_never().is_some() {
            *closed = None;
            return true;
        }
        false
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // 不等回复：`close_all` 在应用退出时调，portal 卡住也不能拖住退出。
        let closed = bus::proxy(&self.conn, DESTINATION, self.path.as_str(), SESSION_IFACE)
            .and_then(|session| session.call_noreply("Close", &()));
        if let Err(e) = closed {
            tracing::debug!(error = %e, "focus portal: Session.Close failed");
        }
    }
}
