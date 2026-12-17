//! llm 节点的常量（零魔法值；本文件 ≤150 行）：DAB 流式对话接口的路径、帧字段与请求体口径，
//! 出处是图形版 `flow/nodes/runners/llm.ts` / `llmStream.ts` 与 DAB `api/llm_routes.py`。

use std::time::Duration;

/// DAB 流式对话接口（图形版写 `/api/v1/desktop/llm/chat/stream`，经 `agentEndpoint.ts` 改写成这个）。
pub const LLM_STREAM_PATH: &str = "/api/v1/desktop-agent/llm/chat/stream";
/// 本地模型核心形态的 sidecar 推理路由（同前端 `llmLocal.ts` 的 `FLOW_LLM_LOCAL_PATH`）。
pub const LOCAL_LLM_PATH: &str = "/api/v1/agent/flow-llm/generate";

/// 取租约要求的最小剩余有效期（秒）。
pub const LEASE_MINIMUM_TTL_SECS: i64 = 60;
/// 401 之后再要一份时要的有效期（broker 允许的最大值，逼它真的轮转；同 `kb_client`）。
pub const LEASE_RENEW_TTL_SECS: i64 = 600;
/// 只限连接的等待；整次请求的上限由节点超时策略管（同图形版把 `signal` 交给 fetch）。
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// SSE 行与帧（同 `llmStream.ts`）。
pub(crate) mod frames {
    pub const LINE_FEED: u8 = b'\n';
    pub const DATA_PREFIX: &str = "data:";
    pub const DONE_SENTINEL: &str = "[DONE]";
    pub const TYPE: &str = "type";
    pub const DELTA: &str = "delta";
    pub const DONE: &str = "done";
    pub const ERROR: &str = "error";
    pub const QUOTA: &str = "quota";
    pub const CODE: &str = "code";
    /// 错误帧的说明：DAB 写在 `error`，个别分支写 `message`。
    pub const ERROR_TEXT: &str = "error";
    pub const MESSAGE: &str = "message";
    /// HTTP 错误体：`{"detail": {"code", "message"}}` 或 `{"detail": "..."}`。
    pub const DETAIL: &str = "detail";
}

/// 额度快照里写进日志的字段（DAB `serialize_quota`；金额是十进制字符串，原样保留）。
pub(crate) mod quota {
    pub const BUDGET: &str = "budget";
    pub const USED: &str = "used";
    pub const REMAINING: &str = "remaining";
}

/// DAB 的错误码与说明片段。
pub(crate) mod dab {
    /// 内容已完整、只是用量没同步落账（DAB 用它代替 `done`）。
    pub const USAGE_ACCOUNTING_UNAVAILABLE: &str = "USAGE_ACCOUNTING_UNAVAILABLE";
    /// 推理要求企业上下文（`require_inference_context` 的 403 说明：required / incomplete）。
    pub const ENTERPRISE_CONTEXT: &str = "enterprise context";
}

/// 请求体字段与取值（同 `llm.ts`）。
pub(crate) mod body {
    pub const MODEL_KEY: &str = "model_key";
    pub const MESSAGES: &str = "messages";
    pub const PARAMS: &str = "params";
    pub const QUOTA_REQUEST_ID: &str = "quota_request_id";
    pub const ROLE: &str = "role";
    pub const CONTENT: &str = "content";
    pub const ROLE_SYSTEM: &str = "system";
    pub const ROLE_USER: &str = "user";
    pub const TEMPERATURE: &str = "temperature";
    pub const THINKING: &str = "thinking";
    pub const THINKING_DISABLED: &str = "disabled";
    pub const THINKING_ENABLED: &str = "enabled";
    pub const REASONING_EFFORT: &str = "reasoning_effort";
    /// 多模态内容块。
    pub const PART_TYPE: &str = "type";
    pub const PART_TEXT: &str = "text";
    pub const PART_IMAGE_URL: &str = "image_url";
    pub const IMAGE_URL: &str = "url";
    pub const IMAGE_DETAIL: &str = "detail";
    pub const IMAGE_DETAIL_AUTO: &str = "auto";
    /// context + data + prompt 之间的分隔。
    pub const TEXT_JOIN: &str = "\n\n";
    /// `outputFormat = structured` 时尝试按 JSON 解析一次。
    pub const OUTPUT_STRUCTURED: &str = "structured";
}

/// 图片输入：已是链接 / data URL 的原样带；本机路径读成 data URL（同 `toDataUrlIfLocal`）。
pub(crate) mod image {
    pub const DATA_IMAGE_PREFIX: &str = "data:image/";
    pub const HTTP_PREFIX: &str = "http://";
    pub const HTTPS_PREFIX: &str = "https://";
    /// 扩展名 → MIME（同宿主 `fs_read_as_data_url` 的图片部分）；认不出的按二进制。
    pub const MIME_BY_EXT: &[(&str, &str)] = &[
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
        ("jpeg", "image/jpeg"),
        ("webp", "image/webp"),
        ("gif", "image/gif"),
        ("bmp", "image/bmp"),
    ];
    pub const MIME_FALLBACK: &str = "application/octet-stream";
    /// `data:{mime};base64,{内容}`。
    pub const DATA_URL_SCHEME: &str = "data:";
    pub const DATA_URL_BASE64: &str = ";base64,";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 常量锁值：与图形版 / DAB 对齐的协议，改动必须两边一起改。
    #[test]
    fn llm_constants_lock_values() {
        assert_eq!(LLM_STREAM_PATH, "/api/v1/desktop-agent/llm/chat/stream");
        assert_eq!(LOCAL_LLM_PATH, "/api/v1/agent/flow-llm/generate");
        assert_eq!(frames::DATA_PREFIX, "data:");
        assert_eq!(
            dab::USAGE_ACCOUNTING_UNAVAILABLE,
            "USAGE_ACCOUNTING_UNAVAILABLE"
        );
        assert_eq!(body::QUOTA_REQUEST_ID, "quota_request_id");
        assert_eq!(body::THINKING_DISABLED, "disabled");
        assert_eq!(body::TEXT_JOIN, "\n\n");
    }
}
