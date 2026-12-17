//! 宿主改图的错误码（`docs/error-codes.md` §84）与错误形状。
//!
//! 回给 sidecar 的只有 `message`（同图形版：改图失败把错误文字原样交给模型）；码给终端桥方法和
//! 日志用。试运行失败沿用任务引擎 §82 的 `TASK_ENGINE_*`，不在这里换码。

use crate::commands::error::SerializableError;

/// 操作参数不合法：未知配置字段、`subgraph` 形状不对、调度档不对、元信息校验不过。
pub const TASK_GRAPH_OP_INVALID: &str = "TASK_GRAPH_OP_INVALID";
/// 不认识的操作名或节点类型。
pub const TASK_GRAPH_OP_UNKNOWN: &str = "TASK_GRAPH_OP_UNKNOWN";
/// 任务中心里的版本比草稿上次保存的新：拒绝覆盖。
pub const TASK_GRAPH_OP_CONFLICT: &str = "TASK_GRAPH_OP_CONFLICT";
/// 节点、连线、任务或运行结果不存在。
pub const TASK_GRAPH_OP_NODE_NOT_FOUND: &str = "TASK_GRAPH_OP_NODE_NOT_FOUND";
/// 端口不存在或类型不兼容。
pub const TASK_GRAPH_OP_PORT_INCOMPATIBLE: &str = "TASK_GRAPH_OP_PORT_INCOMPATIBLE";
/// 连线会成环（首期只支持无环图）。
pub const TASK_GRAPH_OP_CYCLE: &str = "TASK_GRAPH_OP_CYCLE";
/// 结构不变式：start / end 不可删、唯一节点只能有一个。
pub const TASK_GRAPH_OP_INVARIANT: &str = "TASK_GRAPH_OP_INVARIANT";

/// 一次改图失败：码 + 给模型看的文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OpError {
    pub code: String,
    pub message: String,
}

impl OpError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
        }
    }

    pub fn into_serializable(self) -> SerializableError {
        SerializableError::new(self.code, self.message)
    }
}

/// 任务存储、任务引擎的错误原样带码过来（§82 / 任务存储码不改）。
impl From<SerializableError> for OpError {
    fn from(error: SerializableError) -> Self {
        Self {
            code: error.code,
            message: error.message,
        }
    }
}

pub(crate) type OpResult<T> = Result<T, OpError>;
