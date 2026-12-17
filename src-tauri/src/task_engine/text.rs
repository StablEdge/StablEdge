//! 宿主写进运行记录的文案：存「文案键 + 参数（+ 错误码）」，不存成句的中文。
//!
//! 落盘形状是一段 JSON 串 `{"textKey":"engine.nodeDone","params":{"nodeType":"delay","seconds":"0.0"}}`，
//! 写进 `summary`、节点 `summary` 和日志 `message`。图形版任务中心按 `textKey` 翻译（`tasks` 命名空间），
//! 约定：
//!
//! - 参数 `nodeType` 翻成节点显示名，作为 `label` 交给文案；
//! - 以 `Key` 结尾的参数本身是文案键，先翻译再去掉后缀交给文案（`sourceKey` → `source`）；
//! - 参数值是同形状的对象时递归翻译（节点失败原因嵌在 `engine.nodeFailed` 里）；
//! - 带 `code` 时显示成 `[code] 文案`。
//!
//! 旧记录里的中文句子不是这个形状，原样显示。

use serde::Serialize;
use serde_json::{Map, Value};

/// 文案键（`src/i18n/locales/*/tasks.json`）。`engine.*` 与前端引擎共用，`hostRun.*` 是宿主新增。
pub(crate) mod keys {
    pub const NODE_START: &str = "engine.nodeStart";
    pub const NODE_START_WITH_LIMIT: &str = "engine.nodeStartWithLimit";
    pub const LIMIT_SOURCE_CONFIG: &str = "engine.limitSource.config";
    pub const LIMIT_SOURCE_REGISTRY: &str = "engine.limitSource.registry";
    pub const NODE_DONE: &str = "engine.nodeDone";
    pub const NODE_CANCELLED: &str = "engine.nodeCancelled";
    pub const NODE_TIMEOUT: &str = "engine.nodeTimeout";
    pub const TIMEOUT_ERROR: &str = "engine.timeoutError";
    pub const NODE_FAILED: &str = "engine.nodeFailed";
    pub const NODE_SKIPPED: &str = "engine.nodeSkipped";
    pub const NODE_NOT_RUN_FAILED: &str = "engine.nodeNotRunFailed";
    pub const NODE_NOT_RUN_CANCELLED: &str = "engine.nodeNotRunCancelled";
    pub const STEP_UNFINISHED: &str = "engine.stepUnfinished";
    pub const FLOW_DONE: &str = "engine.flowDone";
    pub const FLOW_FAILED: &str = "engine.flowFailed";
    pub const FLOW_CANCELLED: &str = "engine.flowCancelled";
    pub const CANCEL_REASON_TASK: &str = "engine.cancelReason.task_cancel";
    pub const LAYER_NODE: &str = "engine.layer.node";
    pub const MEDIA_BLOCKED: &str = "runner.mediaNodeBlocked";
    pub const NODE_UNSUPPORTED: &str = "hostRun.nodeUnsupported";
    pub const VAR_UNAVAILABLE: &str = "hostRun.varUnavailable";
    pub const CONDITION_RESULT: &str = "hostRun.conditionResult";
    pub const ITERATION_NOT_ARRAY: &str = "hostRun.iterationNotArray";
    pub const ITERATION_TOO_MANY: &str = "hostRun.iterationTooMany";
    pub const ITERATION_FAILED: &str = "hostRun.iterationFailed";
    pub const LOOP_FAILED: &str = "hostRun.loopFailed";
    pub const REVIEW_WAITING: &str = "hostRun.reviewWaiting";
    pub const REVIEW_APPROVED: &str = "hostRun.reviewApproved";
    pub const REVIEW_REJECTED: &str = "hostRun.reviewRejected";
    pub const REVIEW_TIMEOUT: &str = "hostRun.reviewTimeout";
    /// 调度跳过原因（`task_sched::dispatch` 写进 `skipped` run 的 summary）。
    pub const SKIP_MISSED: &str = "hostRun.skipMissed";
    pub const SKIP_ACTIVE_RUN: &str = "hostRun.skipActiveRun";
    pub const SKIP_CAPACITY: &str = "hostRun.skipCapacity";
    pub const SKIP_INVALID_CONFIG: &str = "hostRun.skipInvalidConfig";
    pub const SKIP_NEEDS_GUI: &str = "hostRun.skipNeedsGui";
    /// 执行节点（1b）：图形版 runner 已有的 `runner.*` 键直接复用，宿主多出来的放 `hostRun.*`。
    pub const SCRIPT_EXIT: &str = "runner.scriptExit";
    pub const SCRIPT_EXIT_OUTPUT: &str = "hostRun.scriptExitOutput";
    pub const SCRIPT_DONE: &str = "runner.scriptDone";
    pub const REMOTE_SENT: &str = "runner.remoteSent";
    pub const REMOTE_NOT_CONFIGURED: &str = "runner.remoteNotConfigured";
    pub const REMOTE_EMPTY: &str = "runner.remoteEmpty";
    pub const REMOTE_FAILED: &str = "hostRun.remoteFailed";
    pub const REMOTE_FAILED_DETAIL: &str = "hostRun.remoteFailedDetail";
    pub const NOTIFY_SENT: &str = "runner.notifySent";
    pub const AGENT_DONE: &str = "runner.agentDone";
    pub const AGENT_ABORTED_BY_HOST: &str = "runner.agentAbortedByHost";
    pub const AGENT_STREAM_ERROR: &str = "runner.agentStreamError";
    pub const MODEL_REQUIRED: &str = "runner.modelRequired";
    pub const LLM_CALLING: &str = "runner.llmCalling";
    pub const LLM_WITH_IMAGE: &str = "runner.llmWithImage";
    pub const LLM_NO_INPUT: &str = "runner.llmNoInput";
    pub const LLM_FAILED: &str = "runner.llmFailed";
    pub const LLM_FAILED_WITH_IMAGE: &str = "runner.llmFailedWithImage";
    pub const LLM_DONE: &str = "runner.llmDone";
    pub const LLM_STREAM_ERROR: &str = "runner.llmStreamError";
    /// llm 额度：`done` 帧带了快照 / 没带 / 用量没同步落账。
    pub const LLM_QUOTA: &str = "hostRun.llmQuota";
    pub const LLM_QUOTA_UNKNOWN: &str = "hostRun.llmQuotaUnknown";
    pub const LLM_ACCOUNTING_PENDING: &str = "hostRun.llmAccountingPending";
    /// 宿主能力返回的错误原文（码另带）。
    pub const NODE_ERROR: &str = "hostRun.nodeError";
    /// 节点要用的宿主状态还没就绪。
    pub const HOST_NOT_READY: &str = "hostRun.hostNotReady";
}

/// 参数名（与文案里的 `{{占位}}` 对应；`nodeType` / `*Key` 由翻译端换算，见文件头）。
pub(crate) mod params {
    pub const NODE_TYPE: &str = "nodeType";
    pub const SECONDS: &str = "seconds";
    pub const LIMIT: &str = "limit";
    pub const SOURCE_KEY: &str = "sourceKey";
    pub const REASON_KEY: &str = "reasonKey";
    pub const LAYER_KEY: &str = "layerKey";
    pub const MESSAGE: &str = "message";
    pub const PORT: &str = "port";
    pub const REF: &str = "ref";
    pub const COUNT: &str = "count";
    pub const MAX: &str = "max";
    pub const INDEX: &str = "index";
    pub const NODE: &str = "node";
    pub const DETAIL: &str = "detail";
    /// `runner.scriptExit` 的退出码。
    pub const CODE: &str = "code";
    /// llm：模型、返回字符数（UTF-16 码元，同 JS `length`）、额度（十进制字符串原样）。
    pub const MODEL: &str = "model";
    pub const CHARS: &str = "chars";
    pub const USED: &str = "used";
    pub const REMAINING: &str = "remaining";
    pub const BUDGET: &str = "budget";
}

/// 一句带键的文案。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunText {
    text_key: &'static str,
    #[serde(skip_serializing_if = "Map::is_empty")]
    params: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

impl RunText {
    pub fn new(text_key: &'static str) -> Self {
        Self {
            text_key,
            params: Map::new(),
            code: None,
        }
    }

    /// 加一个参数（同名覆盖）。
    pub fn with(mut self, name: &str, value: impl Into<Value>) -> Self {
        self.params.insert(name.to_string(), value.into());
        self
    }

    /// 嵌一段文案作参数（翻译端递归翻译）。
    pub fn with_text(self, name: &str, text: &RunText) -> Self {
        let value = serde_json::to_value(text).unwrap_or(Value::Null);
        self.with(name, value)
    }

    pub fn code(mut self, code: &'static str) -> Self {
        self.code = Some(code);
        self
    }

    /// 没带码时补一个（节点自己的码优先）。
    pub fn or_code(mut self, code: &'static str) -> Self {
        self.code.get_or_insert(code);
        self
    }

    /// 落盘用的 JSON 串。
    pub fn render(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| self.text_key.to_string())
    }
}

/// 毫秒 → 日志里的秒数（一位小数，同 `runEngineLog.ts` 的 `seconds`）。
pub(crate) fn seconds(ms: u64) -> String {
    let secs = ms as f64 / super::constants::MS_PER_SECOND as f64;
    format!("{:.*}", super::constants::SECONDS_DIGITS, secs)
}

/// 毫秒 → 超时上限（整秒加 `s`，同 `runEngineLog.ts` 的 `limitText`）。
pub(crate) fn limit_text(ms: u64) -> String {
    let secs = (ms as f64 / super::constants::MS_PER_SECOND as f64).round();
    format!("{secs}s")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_key_params_and_code_in_order() {
        let text = RunText::new(keys::NODE_DONE)
            .with(params::NODE_TYPE, "delay")
            .with(params::SECONDS, seconds(1260));
        assert_eq!(
            text.render(),
            r#"{"textKey":"engine.nodeDone","params":{"nodeType":"delay","seconds":"1.3"}}"#
        );
        let coded = RunText::new(keys::MEDIA_BLOCKED).code("C");
        assert_eq!(
            coded.render(),
            r#"{"textKey":"runner.mediaNodeBlocked","code":"C"}"#
        );
    }

    #[test]
    fn limit_is_whole_seconds() {
        assert_eq!(limit_text(600_000), "600s");
        assert_eq!(limit_text(1_499), "1s");
    }
}
