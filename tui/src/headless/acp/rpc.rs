//! JSON-RPC 2.0 over stdio（ACP 传输：一行一条消息，stdout 只放 ACP 消息，日志写 stderr）。
//! 收：请求、通知、对我方反向请求的应答；发：应答、错误、通知、反向请求（整数 id 从 0 递增）。

use std::io::Write;

use serde::Serialize;
use serde_json::{json, Value};

const JSONRPC_FIELD: &str = "jsonrpc";
const JSONRPC_VERSION: &str = "2.0";
const ID_FIELD: &str = "id";
const METHOD_FIELD: &str = "method";
const PARAMS_FIELD: &str = "params";
const RESULT_FIELD: &str = "result";
const ERROR_FIELD: &str = "error";
/// 错误对象的字段（schema `Error`）。
const ERROR_CODE_FIELD: &str = "code";
const ERROR_MESSAGE_FIELD: &str = "message";
const ERROR_DATA_FIELD: &str = "data";
/// 错误 `data` 里放宿主 / DAB 原码和说明的键（对齐稿 §3 的表）。
pub const DATA_CODE_FIELD: &str = "code";
pub const DATA_MESSAGE_FIELD: &str = "message";
pub const DATA_SESSION_ID_FIELD: &str = "sessionId";

/// ACP / JSON-RPC 错误码（schema `ErrorCode`）与我方自定义的一轮失败码。
pub mod errors {
    pub const PARSE: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const AUTH_REQUIRED: i64 = -32000;
    pub const NOT_FOUND: i64 = -32002;
    /// 一轮失败（额度、实名、策略、模型……）：避开 -32768..-32000 和 -32899..-32800 两个保留区间。
    pub const TURN_FAILED: i64 = -31000;
}

/// 收到的一行。
#[derive(Clone, Debug, PartialEq)]
pub enum Incoming {
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    /// 对我方反向请求的应答：`Err` 是对方回的错误对象。
    Response {
        id: Value,
        result: Result<Value, Value>,
    },
}

impl Incoming {
    /// 坏行（不是 JSON，或不是对象）回 `Err(id)`：能读出 id 时按那个 id 回错，读不出用 `null`。
    pub fn parse(line: &str) -> Result<Self, Value> {
        let value: Value = serde_json::from_str(line).map_err(|_| Value::Null)?;
        let id = value.get(ID_FIELD).cloned();
        let params = value.get(PARAMS_FIELD).cloned().unwrap_or(Value::Null);
        match (value.get(METHOD_FIELD).and_then(Value::as_str), id) {
            (Some(method), Some(id)) => Ok(Self::Request {
                id,
                method: method.to_owned(),
                params,
            }),
            (Some(method), None) => Ok(Self::Notification {
                method: method.to_owned(),
                params,
            }),
            (None, Some(id)) => {
                let result = match value.get(ERROR_FIELD) {
                    Some(error) => Err(error.clone()),
                    None => Ok(value.get(RESULT_FIELD).cloned().unwrap_or(Value::Null)),
                };
                Ok(Self::Response { id, result })
            }
            (None, None) => Err(Value::Null),
        }
    }
}

/// 错误应答。
#[derive(Clone, Debug, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }

    /// 带宿主原码：`data: {code}`。
    pub fn with_code(self, code: &str) -> Self {
        self.with_data(json!({ DATA_CODE_FIELD: code }))
    }

    pub fn invalid_params(detail: impl Into<String>) -> Self {
        Self::new(errors::INVALID_PARAMS, detail)
    }

    pub fn method_not_found(method: &str) -> Self {
        Self::new(errors::METHOD_NOT_FOUND, method)
    }

    pub fn session_not_found(session_id: &str) -> Self {
        Self::new(errors::NOT_FOUND, session_id)
            .with_data(json!({ DATA_SESSION_ID_FIELD: session_id }))
    }

    fn to_value(&self) -> Value {
        let mut error = json!({ ERROR_CODE_FIELD: self.code, ERROR_MESSAGE_FIELD: self.message });
        if let Some(data) = &self.data {
            error[ERROR_DATA_FIELD] = data.clone();
        }
        error
    }
}

/// 写一侧：只在主循环线程里用，一条消息一行、写完就 flush。
pub struct Writer<W: Write> {
    out: W,
    next_id: u64,
}

impl<W: Write> Writer<W> {
    pub fn new(out: W) -> Self {
        Self { out, next_id: 0 }
    }

    fn line(&mut self, value: &Value) {
        // stdout 写不出去（IDE 关了管道）时没有别处可报；主循环随后在 stdin 读到结束就退出。
        let _ = writeln!(self.out, "{value}");
        let _ = self.out.flush();
    }

    pub fn result(&mut self, id: &Value, result: impl Serialize) {
        let result = serde_json::to_value(result).unwrap_or(Value::Null);
        self.line(&json!({ JSONRPC_FIELD: JSONRPC_VERSION, ID_FIELD: id, RESULT_FIELD: result }));
    }

    pub fn error(&mut self, id: &Value, error: &RpcError) {
        let error = error.to_value();
        self.line(&json!({ JSONRPC_FIELD: JSONRPC_VERSION, ID_FIELD: id, ERROR_FIELD: error }));
    }

    pub fn notify(&mut self, method: &str, params: impl Serialize) {
        let params = serde_json::to_value(params).unwrap_or(Value::Null);
        self.line(
            &json!({ JSONRPC_FIELD: JSONRPC_VERSION, METHOD_FIELD: method, PARAMS_FIELD: params }),
        );
    }

    /// 发反向请求，返回 id（应答按它对回来）。
    pub fn request(&mut self, method: &str, params: impl Serialize) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let params = serde_json::to_value(params).unwrap_or(Value::Null);
        self.line(&json!({
            JSONRPC_FIELD: JSONRPC_VERSION,
            ID_FIELD: id,
            METHOD_FIELD: method,
            PARAMS_FIELD: params,
        }));
        id
    }
}

#[cfg(test)]
#[path = "rpc_tests.rs"]
mod tests;
