//! 主循环收的所有消息：键盘、宿主应答、宿主推送、启动进展、断线，进同一个通道。

use crossterm::event::Event;
use serde_json::Value;

use crate::startup::Connected;

/// 客户端自己等到点了（`App::call_within`）的错误码；宿主不发这个码。
pub const TIMED_OUT: &str = "TUI_CLIENT_TIMED_OUT";

/// 宿主返回的失败。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RemoteError {
    pub code: String,
    pub message: String,
    /// 文案的语言键（宿主 `tui_bridge::text`）：有就按本端当前语言渲染，不用宿主渲染好的 `message`。
    pub message_key: Option<String>,
    /// `message_key` 的插值参数。
    pub params: Vec<(String, String)>,
    /// 登录冷却还剩多少秒（只有 `LOGIN_THROTTLED` 带）。
    pub retry_after_seconds: Option<u64>,
    /// 整个错误对象：桥把附带字段（确认卡的 `marker` / `receipt` / `unresolved`、`field` 等）摊平在
    /// 这一层，按错误码取；不是宿主应答来的为 `Null`。装箱是为了让 `Result<_, RemoteError>` 不超过
    /// clippy `result_large_err` 的 128 字节。
    pub extra: Box<Value>,
}

/// 用户只看说明，不看错误码；带语言键时按当前语言渲染。
impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.message_key {
            Some(key) => {
                let params: Vec<(&str, &str)> = self
                    .params
                    .iter()
                    .map(|(name, value)| (name.as_str(), value.as_str()))
                    .collect();
                f.write_str(&crate::i18n::tf(key, &params))
            }
            None => f.write_str(&self.message),
        }
    }
}

/// 错误里的 `params` 对象 → 参数表；非字符串的值按 JSON 文本，不是对象时为空。
pub fn string_pairs(params: Option<&Value>) -> Vec<(String, String)> {
    let Some(map) = params.and_then(Value::as_object) else {
        return Vec::new();
    };
    map.iter()
        .map(|(name, value)| {
            let value = value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned);
            (name.clone(), value)
        })
        .collect()
}

/// 等宿主的阶段；文案里不出现地址、端口、路径。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Starting,
    Connecting,
    Restoring,
}

impl Phase {
    pub fn text(self) -> String {
        crate::i18n::t(match self {
            Self::Starting => "tui:status.phase.starting",
            Self::Connecting => "tui:status.phase.connecting",
            Self::Restoring => "tui:status.phase.restoring",
        })
    }
}

/// 后台连接线程发来的进展。
pub enum Startup {
    Phase(Phase),
    Done(Box<Connected>),
    Failed(String),
    /// 同一个应用在跑、等了一会儿桥也没起来（旧版图形版）：换说明页。
    OldGui,
}

/// 断线后后台重连线程的结果（`crate::reconnect`）。
pub enum Reconnect {
    Done(Box<Connected>),
    /// 不再重试：新宿主版本谈不拢、拉不起宿主。
    Failed(String),
}

pub enum Msg {
    Input(Event),
    Reply {
        id: u64,
        result: Result<Value, RemoteError>,
    },
    Event {
        name: String,
        data: Value,
    },
    Startup(Startup),
    /// 主循环得停的断开（通道没了、键盘读不了）。
    Disconnected,
    /// 宿主那头断了（读线程读到头）：标断线并在后台重连。
    BridgeClosed,
    Reconnect(Reconnect),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyed_errors_render_in_the_client_language() {
        let line = r#"{"id":1,"error":{"code":"X","message":"host text",
            "message_key":"tui:bridge.missingParam","params":{"name":"text","n":2}}}"#;
        let Some((_, Err(error))) =
            crate::bridge::parse_reply(&serde_json::from_str(line).unwrap())
        else {
            panic!("expected error reply");
        };
        assert_eq!(
            error.message_key.as_deref(),
            Some("tui:bridge.missingParam")
        );
        assert!(error.params.contains(&("n".to_owned(), "2".to_owned())));
        let expected = crate::i18n::tf("tui:bridge.missingParam", &[("name", "text")]);
        assert_eq!(error.to_string(), expected);
        assert_ne!(error.to_string(), "host text");
    }

    #[test]
    fn errors_without_key_show_the_host_message() {
        let error = RemoteError {
            message: "host text".to_owned(),
            ..RemoteError::default()
        };
        assert_eq!(error.to_string(), "host text");
        assert!(string_pairs(Some(&Value::from("x"))).is_empty());
    }
}
