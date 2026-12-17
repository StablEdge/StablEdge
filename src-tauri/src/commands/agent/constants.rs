//! Agent / Sidecar 域的**唯一**常量定义点。
//!
//! 包含错误码、sidecar HTTP 路由路径段、HTTP/SSE 默认值与 SSE 协议锚点。
//! 任何路径段 / 默认值 / 协议字段名改动都属跨进程契约改动，需同步更新：
//!
//! - sidecar `python/app/api/agent/` 的路由声明；
//! - 前端 `src/api/errorCodes.ts`；
//! - `docs/events.md` §2.1 / `docs/architecture.md`。
//!
//! 配套锁值回归见 `tests::*_lock_values`。

/// `agent_*` 域的 `SerializableError.code` 常量。
pub mod agent_codes {
    /// 所有 `agent_*` 命令（send_message / abort_stream / submit_tool_approval /
    /// submit_question_answer / model_assignments_get / model_assignments_update）
    /// 的统一失败 code。
    ///
    /// `message` 字段形如 `"<op>: <e>"` 或 `"<op>.<step>: <e>"`。
    ///
    /// `retryable` 按分支判定：**"Sidecar 尚未就绪"** = `true`；
    /// HTTP 请求 / 响应非 2xx / JSON 解析 / 凭据推送耗尽 = `false`。
    pub const OP_FAILED: &str = "AGENT_OP_FAILED";
    /// `agent_send_message` 注册流槽时该 thread 已有活动流（`RegisterStreamResult::ThreadBusy`），
    /// 本轮没有发出；`retryable = false`。与前端 `ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE` 对齐。
    pub const THREAD_STREAM_ACTIVE: &str = "AGENT_THREAD_STREAM_ACTIVE";
}

/// `sidecar_*` 域的 `SerializableError.code` 常量。
pub mod sidecar_codes {
    /// 所有 `sidecar_*` 命令的统一失败 code。
    ///
    /// 用于 `sidecar_json_request` / `sidecar_kb_upload` 代发：未就绪、换代途中断管道标
    /// `retryable = true`，其余失败不可重试。
    pub const OP_FAILED: &str = "SIDECAR_OP_FAILED";
}

/// Sidecar HTTP 路由的**唯一定义点**（`docs/工程化落地标准.md §2.5`）。
///
/// 本组常量是宿主 → sidecar 的跨进程 URL 契约，与 `python/app/api/agent/`
/// 一侧的路由声明必须一一对齐；任何路径段改动都需同改 Python 侧并更新
/// `docs/events.md` / `docs/architecture.md`。配套锁值回归见
/// `tests::sidecar_routes_lock_values`。宿主经私有管道发这些路径，sidecar 不再监听端口。
pub mod sidecar_routes {
    pub const AGENT_STREAM: &str = "/api/v1/agent/stream";
    pub const AGENT_CANCEL: &str = "/api/v1/agent/cancel";
    pub const AGENT_CANCEL_SUBAGENT: &str = "/api/v1/agent/cancel-subagent";
    /// 后台子代理事件与状态的长轮询 / 结论认领与结算（`python/app/api/agent/worker_routes.py`）。
    pub const AGENT_WORKERS_POLL: &str = "/api/v1/agent/workers/poll";
    pub const AGENT_WORKERS_CLAIM: &str = "/api/v1/agent/workers/claim";
    pub const AGENT_WORKERS_SETTLE: &str = "/api/v1/agent/workers/settle";
    /// 用户在提示条上取消后台压缩（同一文件）。
    pub const AGENT_WORKERS_CANCEL_COMPACTION: &str = "/api/v1/agent/workers/cancel-compaction";
    /// 用户在子代理标签页里插话 / 续聊（同一文件）。
    pub const AGENT_WORKERS_STEER: &str = "/api/v1/agent/workers/steer";
    pub const AGENT_WORKERS_MESSAGE: &str = "/api/v1/agent/workers/message";
    /// 主对话运行中插话（`python/app/api/agent/steer_routes.py`）。
    pub const AGENT_STEER: &str = "/api/v1/agent/steer";
    /// 宿主断流 / 停止后查本条流已注入的轮中送达（`python/app/api/agent/midround_routes.py`）。
    pub const AGENT_MIDROUND_DELIVERIES: &str = "/api/v1/agent/midround-deliveries";
    pub const AGENT_TOOL_APPROVAL: &str = "/api/v1/agent/tool-approval";
    pub const AGENT_ANSWER_QUESTION: &str = "/api/v1/agent/answer-question";
    pub const AGENT_TASK_GRAPH_OPERATION_RESULT: &str = "/api/v1/agent/task-graph-operation-result";
    /// 办公室负责人这一轮还在跑时，用户的中途发言（`python/app/agent/team/inbox_route.py`）。
    pub const AGENT_TEAM_LEAD_MESSAGE: &str = "/api/v1/agent/team/lead-message";
    /// 角色资料上传后让 sidecar 解析并更新索引（`python/app/agent/team/knowledge_route.py`）。
    pub const AGENT_TEAM_ROLE_KNOWLEDGE_INDEX: &str = "/api/v1/agent/team/role-knowledge/index";
    /// 外部任务准入的模型研判（`python/app/api/agent/issue_intake_routes.py`）。
    pub const AGENT_ISSUE_INTAKE_JUDGE: &str = "/api/v1/agent/issue-intake/judge";
    /// 同事转发的整段摘要（`python/app/api/share_summary_routes.py`，挂在 `/api/v1/share`）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const SHARE_SUMMARY: &str = "/api/v1/share/summary";
    /// 系统唤醒 / 时钟跳变通知，让 sidecar 断开卡住的模型流（`python/app/api/runtime_routes.py`）。
    pub const RUNTIME_CLOCK_GAP: &str = "/api/v1/runtime/clock-gap";
    pub const SETTINGS_MODELS: &str = "/api/v1/settings/models";
    /// 可用 model_key 清单（渠道 `!model` 命令要列给对面看）。
    pub const SETTINGS_MODEL_KEYS: &str = "/api/v1/settings/model-keys";
    /// 兜底模型链（`python/app/api/model_failover_routes.py`，整表替换）。
    pub const SETTINGS_FALLBACK_MODELS: &str = "/api/v1/settings/fallback-models";
}

/// 默认值 / 阈值的**唯一定义点**（§2.5）。
///
/// 配套锁值回归见 `tests::defaults_lock_values`。
pub mod defaults {
    /// 审批 / 应答 HTTP 超时（秒）。
    pub const APPROVAL_HTTP_TIMEOUT_SECS: u64 = 10;
    /// agent stream 取消通知 HTTP 超时（秒）。
    pub const STREAM_CANCEL_TIMEOUT_SECS: u64 = 2;
    /// 主对话插话投递 / 查询 HTTP 超时（秒）。
    pub const USER_STEER_HTTP_TIMEOUT_SECS: u64 = 10;
    /// 合成收尾帧前查轮中送达账本的 HTTP 超时（秒）：卡在停止 / 断流的收尾路径上，宁短勿长。
    pub const MIDROUND_LEDGER_HTTP_TIMEOUT_SECS: u64 = 2;
    /// 中止后等 send task 完成清理的上限（秒）：停止、切账号、僵尸槽回收共用。
    pub const ABORT_COMPLETION_WAIT_SECS: u64 = 5;

    /// `agent_send_message` 的 `chat_mode` 默认值。
    pub const DEFAULT_CHAT_MODE: &str = "agent";
}

/// 僵尸流槽判活回收（Q-286-3，`state::stream_liveness`）。毫秒，按槽的单调时钟计。
pub mod stream_reclaim {
    /// 终结帧已转发、超过这么久仍没注销流槽，视为疑似僵死。
    pub const STALE_TERMINAL_GRACE_MS: u64 = 10_000;
    /// 这么久没收到任何帧（sidecar 每 15 秒一次心跳）视为疑似僵死；与前端看门狗静默上限一致。
    pub const STALE_SILENCE_LIMIT_MS: u64 = 90_000;
    /// 终结帧转发后最多再等 sidecar 断开连接这么久，超时即退出读循环。
    pub const TERMINAL_EOF_GRACE_MS: u64 = 5_000;
}

/// 插件包裹说明 `plugin_chips` 的上限（草案 §1 / §4，与 sidecar `plugin_chip_references.py` 同口径）。
/// 宿主只丢不截：任一字段超限的整条丢掉并记 warn，超出条数的部分同样丢掉。
pub mod plugin_chips {
    /// 一条消息最多带几条包裹说明。
    pub const MAX_ITEMS: usize = 10;
    pub const LABEL_MAX_CHARS: usize = 40;
    pub const REF_MAX_CHARS: usize = 256;
    pub const TEXT_MAX_CHARS: usize = 2000;
    /// pluginId / chipId / pluginName 的兜底上限：只防超长请求，正常值远短于它。
    pub const ID_MAX_CHARS: usize = 128;
}

/// SSE 协议锚点的**唯一定义点**（§2.5）。
///
/// sidecar 的 SSE 响应按 `data: <json>\n\n` 分帧，`type` 字段值为 `done` /
/// `error` 时前端视为终止态。配套锁值回归见 `tests::sse_constants_lock_values`。
pub mod sse {
    pub const DATA_PREFIX: &str = "data: ";
    pub const EVENT_DELIMITER: &str = "\n\n";
    pub const TYPE_FIELD: &str = "type";
    pub const DONE_TYPE: &str = "done";
    pub const ERROR_TYPE: &str = "error";
    pub const QUOTA_SETTLEMENT_TYPE: &str = "quota_settlement";
    /// 签名思考块帧（含 `redacted_thinking` / 仅签名块）：前端原样落库供回放，宿主不解析。
    pub const THINKING_BLOCKS_TYPE: &str = "thinking_blocks";
    pub const MESSAGE_FIELD: &str = "message";
    pub const REASON_FIELD: &str = "reason";
    pub const ABORTED_REASON: &str = "aborted";
    pub const STREAM_ID_FIELD: &str = "stream_id";
    /// 宿主注入的帧归属线程；与 sidecar 自带的 `thread_id`（可能是子线程）区分开。
    /// 前端 `SSE_STREAM_THREAD_ID_FIELD` 必须与之同值。
    pub const STREAM_THREAD_ID_FIELD: &str = "stream_thread_id";
    /// 宿主日志里 thread / stream id 只记前缀，足以区分又不整串落盘。
    pub const LOG_ID_PREFIX_CHARS: usize = 16;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_codes_lock_values() {
        assert_eq!(agent_codes::OP_FAILED, "AGENT_OP_FAILED");
        assert_eq!(
            agent_codes::THREAD_STREAM_ACTIVE,
            "AGENT_THREAD_STREAM_ACTIVE"
        );
    }

    #[test]
    fn sidecar_codes_lock_values() {
        assert_eq!(sidecar_codes::OP_FAILED, "SIDECAR_OP_FAILED");
    }

    #[test]
    fn sidecar_routes_lock_values() {
        assert_eq!(sidecar_routes::AGENT_STREAM, "/api/v1/agent/stream");
        assert_eq!(sidecar_routes::AGENT_CANCEL, "/api/v1/agent/cancel");
        assert_eq!(
            sidecar_routes::AGENT_CANCEL_SUBAGENT,
            "/api/v1/agent/cancel-subagent"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_POLL,
            "/api/v1/agent/workers/poll"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_CLAIM,
            "/api/v1/agent/workers/claim"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_SETTLE,
            "/api/v1/agent/workers/settle"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_CANCEL_COMPACTION,
            "/api/v1/agent/workers/cancel-compaction"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_STEER,
            "/api/v1/agent/workers/steer"
        );
        assert_eq!(
            sidecar_routes::AGENT_WORKERS_MESSAGE,
            "/api/v1/agent/workers/message"
        );
        assert_eq!(sidecar_routes::AGENT_STEER, "/api/v1/agent/steer");
        assert_eq!(
            sidecar_routes::RUNTIME_CLOCK_GAP,
            "/api/v1/runtime/clock-gap"
        );
        assert_eq!(
            sidecar_routes::AGENT_MIDROUND_DELIVERIES,
            "/api/v1/agent/midround-deliveries"
        );
        assert_eq!(
            sidecar_routes::AGENT_TOOL_APPROVAL,
            "/api/v1/agent/tool-approval"
        );
        assert_eq!(
            sidecar_routes::AGENT_ANSWER_QUESTION,
            "/api/v1/agent/answer-question"
        );
        assert_eq!(
            sidecar_routes::AGENT_TASK_GRAPH_OPERATION_RESULT,
            "/api/v1/agent/task-graph-operation-result"
        );
        assert_eq!(
            sidecar_routes::AGENT_TEAM_LEAD_MESSAGE,
            "/api/v1/agent/team/lead-message"
        );
        assert_eq!(
            sidecar_routes::AGENT_TEAM_ROLE_KNOWLEDGE_INDEX,
            "/api/v1/agent/team/role-knowledge/index"
        );
        assert_eq!(sidecar_routes::SETTINGS_MODELS, "/api/v1/settings/models");
        assert_eq!(
            sidecar_routes::SETTINGS_MODEL_KEYS,
            "/api/v1/settings/model-keys"
        );
    }

    #[test]
    fn defaults_lock_values() {
        assert_eq!(defaults::APPROVAL_HTTP_TIMEOUT_SECS, 10);
        assert_eq!(defaults::STREAM_CANCEL_TIMEOUT_SECS, 2);
        assert_eq!(defaults::USER_STEER_HTTP_TIMEOUT_SECS, 10);
        assert_eq!(defaults::MIDROUND_LEDGER_HTTP_TIMEOUT_SECS, 2);
        assert_eq!(defaults::DEFAULT_CHAT_MODE, "agent");
    }

    #[test]
    fn plugin_chip_limits_lock_values() {
        assert_eq!(plugin_chips::MAX_ITEMS, 10);
        assert_eq!(plugin_chips::LABEL_MAX_CHARS, 40);
        assert_eq!(plugin_chips::REF_MAX_CHARS, 256);
        assert_eq!(plugin_chips::TEXT_MAX_CHARS, 2000);
        assert_eq!(plugin_chips::ID_MAX_CHARS, 128);
    }

    #[test]
    fn sse_constants_lock_values() {
        assert_eq!(sse::DATA_PREFIX, "data: ");
        assert_eq!(sse::EVENT_DELIMITER, "\n\n");
        assert_eq!(sse::TYPE_FIELD, "type");
        assert_eq!(sse::DONE_TYPE, "done");
        assert_eq!(sse::ERROR_TYPE, "error");
        assert_eq!(sse::QUOTA_SETTLEMENT_TYPE, "quota_settlement");
        assert_eq!(sse::MESSAGE_FIELD, "message");
        assert_eq!(sse::REASON_FIELD, "reason");
        assert_eq!(sse::ABORTED_REASON, "aborted");
        assert_eq!(sse::STREAM_ID_FIELD, "stream_id");
        assert_eq!(sse::STREAM_THREAD_ID_FIELD, "stream_thread_id");
        assert_eq!(sse::LOG_ID_PREFIX_CHARS, 16);
    }

    /// `events::AGENT_STREAM` 是 stream 子域 emit 出口的事件名来源——改它会
    /// 破坏 `docs/events.md §2.1` 契约。这里一并锁住"事件名常量必须存在"以
    /// 阻止字面量回退。
    #[test]
    fn emits_reference_canonical_event_name() {
        assert_eq!(crate::ipc::constants::events::AGENT_STREAM, "agent_stream");
    }
}
