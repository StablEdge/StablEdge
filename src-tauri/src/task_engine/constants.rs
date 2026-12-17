//! 任务引擎常量（零魔法值；本文件 ≤150 行）。数值与图形版前端引擎逐条对齐，出处写在各条上。

/// 宿主手动运行（终端 `task.run`、任务模式试跑）的 run_id 前缀；调度沿用 `run-sched-`。
pub const RUN_ID_PREFIX_HOST_MANUAL: &str = "run-host-";

/// run_id 末尾随机段的长度（取 uuid simple 形式的前几位，同调度的 `run-sched-{ms}-{rand8}`）。
pub const RUN_ID_RAND_LEN: usize = 8;

/// 节点之外的整次运行日志用这个 nodeId（同 `runEngineLog.ts` 的 `WORKFLOW_LOG_NODE_ID`）。
pub const WORKFLOW_LOG_NODE_ID: &str = "__workflow__";

/// 条件类节点输出里声明「本次激活哪些出口」的保留键（同 `runEngine.ts` 的 `__activePorts`）。
pub const ACTIVE_PORTS_KEY: &str = "__activePorts";

/// 子图节点 id 的分隔符：`{容器}/{第几轮}/{节点}`。
pub const SCOPE_SEPARATOR: &str = "/";

/// 毫秒 / 秒换算。
pub const MS_PER_SECOND: u64 = 1000;

/// 单次尝试的超时硬上限（同 `nodeRuntime.ts` 的 `normalizeTimeout` 与 `policyRegistry.ts` 的缺省
/// `max_ms`）。
pub const NODE_TIMEOUT_HARD_MAX_MS: u64 = 30 * 60 * 1000;

/// 尝试次数上限（同 `nodeRuntime.ts`）。
pub const NODE_MAX_ATTEMPTS_CAP: u32 = 6;

/// registry 没写或写成 0 时的重试退避基数（毫秒，第 n 次重试前等 n 倍）。
pub const NODE_RETRY_BACKOFF_DEFAULT_MS: u64 = 500;

/// 一次运行最多保留的日志条数（同 `runTrace.ts` 的 `RUN_TRACE_MAX_LOGS`）。
pub const RUN_TRACE_MAX_LOGS: usize = 2000;

/// 整次运行日志 JSON 的落盘上限（字符，同 `runTraceFormat.ts` 的 `RUN_LOGS_MAX_CHARS`）。
pub const RUN_LOGS_MAX_CHARS: usize = 64 * 1024;

/// 单节点输出预览的落盘上限（字符，同 `NODE_OUTPUTS_PREVIEW_MAX_CHARS`）。
pub const NODE_OUTPUTS_PREVIEW_MAX_CHARS: usize = 8 * 1024;

/// 截断标记。
pub const TRUNCATION_MARK: char = '…';

/// 日志级别（同 `ExecutionLogEntry.level`）。
pub const LOG_LEVEL_INFO: &str = "info";
pub const LOG_LEVEL_WARN: &str = "warn";
pub const LOG_LEVEL_ERROR: &str = "error";

/// 秒数日志保留的小数位（同 `runEngineLog.ts` 的 `SECONDS_DIGITS`）。
pub const SECONDS_DIGITS: usize = 1;

/// variable_aggregator 的 join 策略没配分隔符时用换行（同 `variableAggregator.ts`）。
/// delay 的等待秒数在 wire 上必填（`delaySecs`），前端 runner 的缺省 5 秒在这里用不到。
pub const AGGREGATOR_JOIN_SEPARATOR: &str = "\n";

/// iteration 节点：轮数下限 / 上限（同 `iteration.ts`）。
pub const ITERATION_MIN: u32 = 1;
pub const ITERATION_MAX: u32 = 1000;

/// loop 节点：轮数下限 / 上限（同 `loop.ts`）。
pub const LOOP_MIN: u32 = 1;
pub const LOOP_MAX: u32 = 1000;

/// 人工审核等人的上限（秒）：24 小时，超时节点失败（`TASK_ENGINE_REVIEW_TIMEOUT`）。
pub const HUMAN_REVIEW_TIMEOUT_SECS: u64 = 24 * 60 * 60;

/// 节点输出端口名（同 `flow/nodes/defs/portCatalog.ts`）。
pub(crate) mod ports {
    pub const TRIGGER: &str = "trigger";
    pub const RESULT: &str = "result";
    pub const TEXT: &str = "text";
    pub const DATA: &str = "data";
    pub const INPUTS: &str = "inputs";
    pub const INPUT: &str = "input";
    pub const OUTPUT: &str = "output";
    pub const ITEMS: &str = "items";
    pub const RESULTS: &str = "results";
    pub const COUNT: &str = "count";
    pub const PASSES: &str = "passes";
    pub const ITEM: &str = "item";
    pub const INDEX: &str = "index";
    pub const PREVIOUS: &str = "previous";
    pub const PASS: &str = "pass";
    pub const BRANCH_TRUE: &str = "true";
    pub const BRANCH_FALSE: &str = "false";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 常量锁值：与图形版前端引擎对齐的行为协议，改动必须两边一起改。
    #[test]
    fn engine_constants_lock_values() {
        assert_eq!(RUN_ID_PREFIX_HOST_MANUAL, "run-host-");
        assert_eq!(NODE_TIMEOUT_HARD_MAX_MS, 1_800_000);
        assert_eq!(NODE_MAX_ATTEMPTS_CAP, 6);
        assert_eq!(RUN_TRACE_MAX_LOGS, 2000);
        assert_eq!(RUN_LOGS_MAX_CHARS, 65_536);
        assert_eq!(NODE_OUTPUTS_PREVIEW_MAX_CHARS, 8192);
        assert_eq!(HUMAN_REVIEW_TIMEOUT_SECS, 86_400);
    }
}
