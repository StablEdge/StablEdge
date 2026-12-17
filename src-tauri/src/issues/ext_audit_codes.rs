//! 外部操作审计与 Agent 上下文上传（0.4.7 P11，`issues::platform::ext_audit*` / `ext_context*`）的错误码；
//! 由 [`super::codes`] 重导出，引用路径照旧是 `crate::issues::codes::*`。登记见 `docs/error-codes.md` §65。
//! 这两个码只在 `/secure/issue/ext/context` 上返回给 sidecar；sidecar 吞掉、只记日志，不挡决定。

/// `mode=store` 没有对得上的 prepare 票据：没 prepare 过、超过 10 分钟、对话不对、登录身份变了，
/// 或这个 client_ref 已经存过。不要重试，下次出卡重新 prepare。
pub const ISSUE_EXT_CONTEXT_TICKET_INVALID: &str = "ISSUE_EXT_CONTEXT_TICKET_INVALID";
/// 上下文包结构不对：不是对象、`schema` 不是 `agent_context.v1`、嵌套超过 64 层、`upto_segment` 为负。
pub const ISSUE_EXT_CONTEXT_INVALID: &str = "ISSUE_EXT_CONTEXT_INVALID";
