//! 任务引擎错误码（`docs/error-codes.md` §82）与错误构造器。

use crate::commands::error::SerializableError;

/// 图里有当前宿主跑不了的节点（预检）；`message` 是 `{node_id} ({node_type})`。
/// `SerializableErrorDetails` 是生成类型，不加字段；要结构化节点信息的调用方直接用 [`UnsupportedNode`]。
pub const TASK_ENGINE_NODE_UNSUPPORTED: &str = "TASK_ENGINE_NODE_UNSUPPORTED";
/// 同一任务已在本进程的宿主引擎里运行（`active::register` 拒绝登记）。全局并发由调度闸门判定，不回本码。
pub const TASK_ENGINE_BUSY: &str = "TASK_ENGINE_BUSY";
/// 运行被取消（`task.cancel` 或宿主退出）。
pub const TASK_ENGINE_CANCELLED: &str = "TASK_ENGINE_CANCELLED";
/// 节点超过超时上限（节点配置或 registry 的 timeout_policy）。
pub const TASK_ENGINE_NODE_TIMEOUT: &str = "TASK_ENGINE_NODE_TIMEOUT";
/// 节点失败的总码；节点自己的码（`CODE_RUN_*`、`FLOW_HTTP_*`…）写在节点 summary 里。
pub const TASK_ENGINE_NODE_FAILED: &str = "TASK_ENGINE_NODE_FAILED";
/// 人工审核超时（`HUMAN_REVIEW_TIMEOUT_SECS`）。
pub const TASK_ENGINE_REVIEW_TIMEOUT: &str = "TASK_ENGINE_REVIEW_TIMEOUT";
/// agent 或 llm 节点没有明确模型（`auto` 或空）。
pub const TASK_ENGINE_MODEL_REQUIRED: &str = "TASK_ENGINE_MODEL_REQUIRED";
/// 取消或查看时 run 不存在。
pub const TASK_ENGINE_RUN_NOT_FOUND: &str = "TASK_ENGINE_RUN_NOT_FOUND";
/// llm 节点拿不到可用的推理凭据：没登录、401 续一份仍被拒、不是企业上下文（DAB 403）。
pub const TASK_ENGINE_LLM_AUTH: &str = "TASK_ENGINE_LLM_AUTH";
/// llm 节点：DAB 开流前就报用量没法落账（`USAGE_ACCOUNTING_UNAVAILABLE`）；流尾的同码错误帧只记 warn。
pub const TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE: &str = "TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE";

/// 媒体生成节点后端未接入（沿用前端 `constants.ts` 的同名码，图形版同样整次失败）。
pub const MEDIA_BACKEND_NOT_CONFIGURED: &str = "MEDIA_BACKEND_NOT_CONFIGURED";

/// 预检不通过：哪个节点、什么类型、哪条原因码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UnsupportedNode {
    pub node_id: String,
    pub node_type: String,
    pub reason_code: &'static str,
}

impl UnsupportedNode {
    /// 对外错误：码就是原因码。
    pub fn to_error(&self) -> SerializableError {
        SerializableError::new(
            self.reason_code,
            format!("{} ({})", self.node_id, self.node_type),
        )
    }
}

pub(crate) fn busy(detail: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(TASK_ENGINE_BUSY, detail.to_string())
}

pub(crate) fn run_not_found(run_id: &str) -> SerializableError {
    SerializableError::new(TASK_ENGINE_RUN_NOT_FOUND, run_id.to_string())
}
