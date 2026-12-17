//! 管道 JSON 帧的消息形状（对齐稿 v0.1 §1.3；字段名真源见 `ipc::sidecar_pipe::fields`、
//! `ipc::sidecar_pipe_session::fields`，`wire_tests` 逐个核对 serde 名与常量一致）。

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::ipc::sidecar_pipe_codes as codes;

/// `res.err`：传输层失败或被调方抛的业务错误。`detail` 放结构化附加信息（如 `detail.origin`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct PipeErr {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

impl PipeErr {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
            detail: None,
        }
    }

    pub(crate) fn protocol(message: impl Into<String>) -> Self {
        Self::new(codes::PROTOCOL_ERROR, message)
    }
}

impl std::fmt::Display for PipeErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for PipeErr {}

fn is_false(value: &bool) -> bool {
    !*value
}

/// 一条 JSON 帧。`kind` 是标签；不认识的 `kind` 解析失败，按协议错误断开。多出来的字段忽略。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Msg {
    Req {
        id: u64,
        method: String,
        #[serde(default)]
        params: Value,
        /// 请求的 request id、trace id 等，放 `params` 外层，日志对齐用。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        meta: Option<Value>,
        /// 剩余时长；被调方据此提前放弃，且不超过自己登记的超时。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        deadline_ms: Option<u64>,
        /// 随后有该 id 的二进制附件帧，以 `end` 收尾。
        #[serde(default, skip_serializing_if = "is_false")]
        blob: bool,
    },
    Res {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ok: Option<Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        err: Option<PipeErr>,
    },
    Chunk {
        id: u64,
        seq: u32,
        data: Value,
    },
    End {
        id: u64,
        seq: u32,
    },
    Cancel {
        id: u64,
    },
    Credit {
        id: u64,
        n: u32,
    },
    Note {
        method: String,
        #[serde(default)]
        params: Value,
    },
    Hello {
        protocol_version: u64,
        pid: u32,
        #[serde(default)]
        sidecar_version: String,
        #[serde(default)]
        features: Vec<String>,
    },
    Ready {
        #[serde(default)]
        components: Map<String, Value>,
    },
}

impl Msg {
    pub(crate) fn res(id: u64, result: Result<Value, PipeErr>) -> Self {
        match result {
            Ok(value) => Msg::Res {
                id,
                ok: Some(value),
                err: None,
            },
            Err(err) => Msg::Res {
                id,
                ok: None,
                err: Some(err),
            },
        }
    }

    pub(crate) fn note(method: &str, params: Value) -> Self {
        Msg::Note {
            method: method.to_owned(),
            params,
        }
    }
}
