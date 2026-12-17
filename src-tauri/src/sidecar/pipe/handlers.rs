//! 对端（sidecar）发起、本端（宿主）处理的方法表 `pipe_handlers`（对齐稿 v0.1 §1.3、§3）。
//!
//! 宿主侧的方法（`net.upstream`、安全网关回调）在建会话前登记进 [`PipeHandlers`]，建好后只读。
//! 处理函数拿到 [`HostCall`]：参数、可选的附件流、回包流的发送端；返回 [`Reply::Value`] 回一个
//! `res`，或者先经 `out` 发若干 `chunk`/二进制再返回 [`Reply::Streamed`]，由管道补 `end`。
//! 出错返回 [`PipeErr`]，原样进 `res.err`；处理函数被取消（对端 `cancel`、超时、管道断）时任务直接中止。

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::Value;

use super::flow::StreamOut;
use super::incoming::BlobRx;
use super::wire::PipeErr;

/// 一次对端调用。
pub(crate) struct HostCall {
    pub method: String,
    pub params: Value,
    pub meta: Option<Value>,
    /// 对端给的剩余时长（管道已按它设了超时，这里只供处理函数参考）。
    pub deadline: Option<Duration>,
    /// 附件二进制，没有时为 `None`。
    pub blob: Option<BlobRx>,
    /// 回包流的发送端；一问一答的方法不用管它。
    pub out: StreamOut,
}

pub(crate) enum Reply {
    Value(Value),
    Streamed,
}

pub(crate) type Handler =
    Arc<dyn Fn(HostCall) -> BoxFuture<'static, Result<Reply, PipeErr>> + Send + Sync>;

#[derive(Default)]
pub(crate) struct PipeHandlers {
    map: HashMap<String, Handler>,
}

impl PipeHandlers {
    /// 登记一个方法；同名重复登记是代码错误，直接 panic，启动时就能发现。
    pub(crate) fn register<F, Fut>(&mut self, method: &str, handler: F)
    where
        F: Fn(HostCall) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Reply, PipeErr>> + Send + 'static,
    {
        let handler: Handler = Arc::new(move |call| Box::pin(handler(call)));
        let previous = self.map.insert(method.to_owned(), handler);
        assert!(previous.is_none(), "pipe handler {method} registered twice");
    }

    pub(super) fn get(&self, method: &str) -> Option<Handler> {
        self.map.get(method).cloned()
    }
}
