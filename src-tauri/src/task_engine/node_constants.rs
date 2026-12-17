//! 执行节点（1b：code / script / http_request / remote / notify / agent / llm）的常量（零魔法值；
//! 本文件 ≤150 行）。端口名与图形版 runner 的返回对象逐个对齐，出处写在各条上。

/// 执行节点的输出端口名（同 `task/runners/*.ts`、`flow/nodes/runners/*.ts` 的返回对象）。
pub(crate) mod node_ports {
    /// script：标准输出、退出码、是否截断（`script.ts`）。
    pub const STDOUT: &str = "stdout";
    pub const EXIT_CODE: &str = "exitCode";
    pub const TRUNCATED: &str = "truncated";
    /// http_request：响应体、状态码、响应头（`httpRequest.ts`；`truncated` 同上）。
    pub const BODY: &str = "body";
    pub const STATUS_CODE: &str = "status_code";
    pub const HEADERS: &str = "headers";
    /// agent：执行摘要（`agentNode.ts`）。
    pub const SUMMARY: &str = "summary";
    /// llm：上游输入口 `context` / `image`（`data` 见 `ports::DATA`）与结构化输出（`llm.ts`）。
    pub const CONTEXT: &str = "context";
    pub const IMAGE: &str = "image";
    pub const STRUCTURED: &str = "structured";
}

/// agent：隐藏对话 id 前缀（同 `task/constants.ts` 的 `AGENT_TASK_THREAD_PREFIX`）与流 id 后缀
/// （同 `agentNode.ts`：`{threadId}-stream`）。
pub const AGENT_THREAD_PREFIX: &str = "task-";
pub const AGENT_STREAM_SUFFIX: &str = "-stream";
/// 对话 id 里不允许的字符（子图作用域的 `/` 等）换成它，id 只留字母数字、`-`、`_`。
pub const AGENT_THREAD_ID_FILL: char = '-';
/// agent：没有 harness 摘要时取正文末尾多少个码元（UTF-16，同 `agentNode.ts` 的 `SUMMARY_FALLBACK_MAX`）。
pub const SUMMARY_FALLBACK_MAX: usize = 500;
/// agent：权限档缺省（同 `agentNode.ts`）。
pub const DEFAULT_UNATTENDED_PROFILE: &str = "read-only";
/// agent / llm：思考开关的「强制关」（`AgentNodeConfig::thinking`）。
pub const THINKING_OFF: &str = "off";

/// script 失败文案里带的 stderr（为空时 stdout）片段上限（UTF-16 码元，同 `script.ts` 的
/// `STDERR_SNIPPET_MAX`）。完整输出在节点记录里。
pub const STDERR_SNIPPET_MAX: usize = 400;

/// http_request：请求头名与按 `bodyType` 补的缺省值（同 `httpRequest.ts`）。
pub const HEADER_CONTENT_TYPE: &str = "content-type";
pub const CONTENT_TYPE_JSON: &str = "application/json";
pub const CONTENT_TYPE_FORM: &str = "application/x-www-form-urlencoded";

#[cfg(test)]
mod tests {
    use super::*;

    /// 常量锁值：与图形版 runner 对齐的行为协议，改动必须两边一起改。
    #[test]
    fn node_constants_lock_values() {
        assert_eq!(STDERR_SNIPPET_MAX, 400);
        assert_eq!(node_ports::EXIT_CODE, "exitCode");
        assert_eq!(node_ports::STATUS_CODE, "status_code");
        assert_eq!(CONTENT_TYPE_FORM, "application/x-www-form-urlencoded");
        assert_eq!(AGENT_THREAD_PREFIX, "task-");
        assert_eq!(AGENT_STREAM_SUFFIX, "-stream");
        assert_eq!(SUMMARY_FALLBACK_MAX, 500);
        assert_eq!(DEFAULT_UNATTENDED_PROFILE, "read-only");
        assert_eq!(THINKING_OFF, "off");
    }
}
