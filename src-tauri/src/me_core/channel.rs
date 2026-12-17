//! 宿主调 sidecar 里 MH 组件的窄接口（对齐稿 v0.1 §9.2）。
//!
//! me-core 不再是独立进程：MH 作为 Python 包跑在 sidecar 里，宿主经 sidecar 的私有管道调它。
//! 管道本身由桌面做（§1、§4）；这里只定 Me 用到的三个方法和一个最小的 trait。
//! `pipe_link` 在管道握手成功时 [`install`] 这一代的实现，sidecar 退出或重启时 [`clear`]。
//! 没装上实现时，所有调用回 `ME_CORE_NOT_READY`，和原来「核心没就绪」同一个码。

use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::Value;

/// 配置代调：`{method, path, query, body, locale}` → `{status, body}`（§9.2 第 1 行）。
pub(crate) const METHOD_CONFIG_REQUEST: &str = "me.config.request";
/// 重新初始化组件（打开数据库、迁移），不重启 sidecar：`{}` → StartReport。
pub(crate) const METHOD_CORE_REINIT: &str = "me.core.reinit";
/// 语音识别：沿用 `asr_client` 的请求形状 `{method, path, query, headers}`，音频作为附带的二进制流。
pub(crate) const METHOD_AUDIO_TRANSCRIBE: &str = "me.audio.transcribe";

/// 管道没接上（sidecar 没起来、握手没完成或组件初始化失败）。
pub(crate) const ERR_NOT_READY: &str = "ME_CORE_NOT_READY";

/// 管道层的失败：取消、超时、对端不在、方法不存在，或组件回的 `err`（§1.3）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ChannelError {
    pub(crate) code: String,
    pub(crate) message: String,
}

impl ChannelError {
    pub(crate) fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    fn not_ready() -> Self {
        Self::new(ERR_NOT_READY, "model core is not ready")
    }
}

/// 随请求附带的二进制内容（§1.4 的 `0x02` 帧），就是管道层的类型：分块、窗口由管道层做。
pub(crate) use crate::sidecar::pipe::calls::ChannelBlob;

/// 宿主 → sidecar 的一次请求 / 响应。实现只做传输，不解释 `params` 与结果。
pub(crate) trait CoreChannel: Send + Sync {
    fn call(
        &self,
        method: &'static str,
        params: Value,
        blob: Option<ChannelBlob>,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<Value, ChannelError>>;
}

static CHANNEL: RwLock<Option<Arc<dyn CoreChannel>>> = RwLock::new(None);

/// 管道握手成功后由 `pipe_link` 调用。
pub(crate) fn install(channel: Arc<dyn CoreChannel>) {
    *CHANNEL.write().unwrap_or_else(PoisonError::into_inner) = Some(channel);
}

/// sidecar 退出或重启时调用；之后的调用回 `ME_CORE_NOT_READY`。
pub(crate) fn clear() {
    *CHANNEL.write().unwrap_or_else(PoisonError::into_inner) = None;
}

fn current() -> Option<Arc<dyn CoreChannel>> {
    CHANNEL
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// 管道现在接没接上。
pub(crate) fn is_ready() -> bool {
    current().is_some()
}

/// 调一次组件；管道没接上时回 `ME_CORE_NOT_READY`。
pub(crate) async fn call(
    method: &'static str,
    params: Value,
    blob: Option<ChannelBlob>,
    timeout: Duration,
) -> Result<Value, ChannelError> {
    let channel = current().ok_or_else(ChannelError::not_ready)?;
    channel.call(method, params, blob, timeout).await
}

#[cfg(test)]
pub(crate) mod testing {
    //! 单测用的脚本化管道：按方法名回预设结果，并记下收到的参数。全局只有一个槽位，
    //! 用到它的测试要串行（`serial` 锁）。

    use std::sync::Mutex;

    use super::*;

    pub(crate) static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    type Reply = Box<dyn Fn(&Value) -> Result<Value, ChannelError> + Send + Sync>;

    pub(crate) struct ScriptedChannel {
        replies: Vec<(&'static str, Reply)>,
        pub(crate) calls: Mutex<Vec<(&'static str, Value)>>,
    }

    impl ScriptedChannel {
        pub(crate) fn new() -> Self {
            Self {
                replies: Vec::new(),
                calls: Mutex::new(Vec::new()),
            }
        }

        pub(crate) fn on(
            mut self,
            method: &'static str,
            reply: impl Fn(&Value) -> Result<Value, ChannelError> + Send + Sync + 'static,
        ) -> Self {
            self.replies.push((method, Box::new(reply)));
            self
        }
    }

    impl CoreChannel for ScriptedChannel {
        fn call(
            &self,
            method: &'static str,
            params: Value,
            _blob: Option<ChannelBlob>,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<Value, ChannelError>> {
            let reply = self
                .replies
                .iter()
                .find(|(name, _)| *name == method)
                .map(|(_, reply)| reply(&params))
                .unwrap_or_else(|| Err(ChannelError::new("METHOD_NOT_FOUND", method)));
            self.calls
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push((method, params));
            Box::pin(async move { reply })
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::testing::{ScriptedChannel, SERIAL};
    use super::*;

    #[tokio::test]
    async fn calls_fail_with_not_ready_until_a_channel_is_installed() {
        let _serial = SERIAL.lock().await;
        clear();
        let error = call(METHOD_CORE_REINIT, json!({}), None, Duration::from_secs(1))
            .await
            .unwrap_err();
        assert_eq!(error.code, ERR_NOT_READY);
        assert!(!is_ready());

        install(Arc::new(
            ScriptedChannel::new().on(METHOD_CORE_REINIT, |_| Ok(json!({"ok": true}))),
        ));
        assert!(is_ready());
        let value = call(METHOD_CORE_REINIT, json!({}), None, Duration::from_secs(1))
            .await
            .unwrap();
        assert_eq!(value, json!({"ok": true}));
        clear();
    }
}
