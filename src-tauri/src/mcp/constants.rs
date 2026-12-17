//! 本地 MCP 的数值上限与时长（设计 `docs/mode/本地MCP接入-完整设计.md` §8.2、§8.4、§8.6、§12）。
//!
//! 字符串类常量（环境变量白名单、危险模式、前缀）在 [`super::constants_text`]。

use std::time::Duration;

/// stderr 环形缓冲上限（§8.2）。
pub const STDERR_RING_BYTES: usize = 256 * 1024;
/// 启动失败（`LOCAL_MCP_START_FAILED`）时附进说明与 WARN 日志的 stderr 摘要：最多这么多行、这么多字符。
pub const STDERR_SUMMARY_MAX_LINES: usize = 20;
pub const STDERR_SUMMARY_MAX_CHARS: usize = 2_000;
/// 取摘要前等 stderr 读到 EOF 的上限（子进程退出后最后几行可能还在管道里）。
pub const STDERR_SETTLE_TIMEOUT: Duration = Duration::from_millis(500);
/// 单条 JSON-RPC 消息上限；rmcp 的 stdio 行读取默认同值，超长行由 rmcp 丢弃。
pub const MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
// TODO(2026-10-31): §8.2「连续 100 行非法 stdout 判为 LOCAL_MCP_PROTOCOL_ERROR」P1 未实现：
// rmcp 3.8.0 的 AsyncRwTransport 把非法行只记 debug 后丢弃，外部无法计数；接入时再加阈值常量。

/// 关闭时等进程自行退出的时间，之后关 Job 结束整棵进程树。
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

pub const STARTUP_TIMEOUT_DEFAULT_SEC: u32 = 30;
pub const STARTUP_TIMEOUT_MIN_SEC: u32 = 5;
pub const STARTUP_TIMEOUT_MAX_SEC: u32 = 120;

pub const TOOL_TIMEOUT_DEFAULT_SEC: u32 = 60;
pub const TOOL_TIMEOUT_MIN_SEC: u32 = 1;
pub const TOOL_TIMEOUT_MAX_SEC: u32 = 600;
/// 一次调用的总时长上限：`toolTimeoutSec` 是空闲超时，收到进度就重新计时，但总时长不超过它（§8.4）。
pub const TOOL_CALL_MAX_TOTAL: Duration = Duration::from_secs(TOOL_TIMEOUT_MAX_SEC as u64);
/// 进度说明（服务器自报）给工具卡的字符上限；与前端 `MCP_PROGRESS_MESSAGE_MAX_CHARS` 一致。
pub const PROGRESS_MESSAGE_MAX_CHARS: usize = 120;

pub const IDLE_TIMEOUT_DEFAULT_MIN: u32 = 10;
pub const IDLE_TIMEOUT_MIN_MIN: u32 = 1;
pub const IDLE_TIMEOUT_MAX_MIN: u32 = 60;
pub const SECONDS_PER_MINUTE: u64 = 60;
/// 空闲检查的轮询间隔。
pub const IDLE_SWEEP_INTERVAL: Duration = Duration::from_secs(30);

pub const OUTPUT_TOKEN_LIMIT_DEFAULT: u32 = 25_000;
pub const OUTPUT_TOKEN_LIMIT_MIN: u32 = 1_000;
pub const OUTPUT_TOKEN_LIMIT_MAX: u32 = 100_000;
/// 估算 token 用的字符比（约 4 字符 / token）。
pub const CHARS_PER_TOKEN_ESTIMATE: usize = 4;
/// 结果超过这么多 token（按原始结果字节估算）时记 warn 日志；工具卡提示待前端接入。
pub const RESULT_WARN_TOKENS: usize = 10_000;

/// 错误文本超过此长度时只保留首尾。
pub const ERROR_TEXT_MAX_CHARS: usize = 11_000;
pub const ERROR_TEXT_KEEP_CHARS: usize = 5_000;

pub const BACKOFF_INITIAL_SEC: u64 = 1;
pub const BACKOFF_MAX_SEC: u64 = 60;
/// 退避抖动比例（±20%）。
pub const BACKOFF_JITTER_RATIO: f64 = 0.2;
/// 连续失败多少次标「故障」并停止自动重试。
pub const FAULT_AFTER_FAILURES: u32 = 5;

/// 全局同时运行的服务器上限，超出时按最近最少使用关闭空闲者。
pub const MAX_RUNNING_SERVERS: usize = 8;

pub const TOOLS_LIST_MAX_PAGES: usize = 50;
pub const TOOLS_LIST_MAX_TOOLS: usize = 2_000;

/// 进模型的工具描述上限。
pub const DESCRIPTION_MAX_CHARS: usize = 2_048;
/// 检索结果摘要上限。
pub const SUMMARY_MAX_CHARS: usize = 200;
/// 服务器级索引每行上限。
pub const INDEX_LINE_MAX_CHARS: usize = 80;
/// 服务器 instructions 作为附注的上限（§12.5）。
pub const INSTRUCTIONS_MAX_CHARS: usize = 1_000;
/// 服务器级索引合计上限（token 估算），超出时只列名称（§12.3）。
pub const INDEX_TOTAL_MAX_TOKENS: usize = 1_000;
/// describe 内联 `inputSchema` 的上限，超出只给顶层属性（§12.3）。
pub const SCHEMA_INLINE_MAX_BYTES: usize = 8 * 1024;

/// 规范工具名上限（OpenAI 函数名上限）。
pub const TOOL_NAME_MAX_CHARS: usize = 64;
/// 超长或冲突时截断到的长度，后接 `_` + 哈希。
pub const TOOL_NAME_TRUNCATE_CHARS: usize = 55;
pub const TOOL_NAME_HASH_HEX_CHARS: usize = 8;
/// 服务器名上限（`^[a-z0-9][a-z0-9_-]{0,31}$`）。
pub const SERVER_NAME_MAX_CHARS: usize = 32;
/// 规整后冲突时追加的序号上限。
pub const SERVER_NAME_SUFFIX_MAX: u32 = 99;

pub const SEARCH_DEFAULT_LIMIT: usize = 10;
pub const SEARCH_MAX_LIMIT: usize = 50;
/// 单个服务器在一次检索结果中最多几条（防抢排名）。
pub const SEARCH_MAX_PER_SERVER: usize = 5;
pub const DESCRIBE_MAX_NAMES: usize = 20;

pub const AUDIT_RETENTION_DAYS: i64 = 30;
pub const AUDIT_MAX_ROWS: i64 = 10_000;
pub const MS_PER_DAY: i64 = 24 * 60 * 60 * 1_000;
/// 日志页「最近调用」条数。
pub const RECENT_CALLS_LIMIT: u32 = 100;
/// 每个服务器保留的连接事件条数。
pub const LOG_EVENTS_MAX: usize = 200;
/// 被删除工具的规则保留天数（§10.4）。
pub const REMOVED_TOOL_RULE_RETENTION_DAYS: i64 = 30;

/// 审批票据有效期。
pub const APPROVAL_TTL: Duration = Duration::from_secs(10 * 60);
/// 同时挂起的审批票据上限，防止 sidecar 无限签发。
pub const APPROVAL_PENDING_MAX: usize = 256;

/// 请求文本 / 配置 JSON 上限。
pub const IMPORT_TEXT_MAX_BYTES: usize = 1024 * 1024;
pub const IMPORT_MAX_SERVERS: usize = 100;
/// 单个服务器配置里的参数 / 环境变量条数上限。
pub const CONFIG_LIST_MAX_ITEMS: usize = 256;
pub const SECRET_VALUE_MAX_BYTES: usize = 8 * 1024;
/// 网关请求里 call_id / 名称等 id 字段的上限。
pub const GATEWAY_ID_MAX_CHARS: usize = 128;
/// 网关 call 参数 JSON 上限。
pub const CALL_ARGUMENTS_MAX_BYTES: usize = 1024 * 1024;
/// 拒绝备注上限。
pub const APPROVAL_NOTE_MAX_CHARS: usize = 500;
/// 导出诊断时 stderr 的最大行数。
pub const DIAGNOSTICS_MAX_LINES: usize = 2_000;
/// JSON Schema 校验递归深度上限。
pub const SCHEMA_CHECK_MAX_DEPTH: usize = 32;
/// 校验错误最多报几条。
pub const SCHEMA_CHECK_MAX_ERRORS: usize = 10;

/// 设置页服务器列表总耗时达到这个值打 warn 分段日志（用户反馈打开 MCP 页要等十几秒）。
pub const LIST_SERVERS_SLOW_WARN: Duration = Duration::from_millis(500);
/// 列表分段日志的 key、计数名与段名。
pub const LIST_TIMING_KEY: &str = "mcp.list_servers";
pub const LIST_COUNT_SERVERS: &str = "servers";
pub const LIST_PHASE_RUNTIME: &str = "runtime_states";
pub const LIST_PHASE_SPAWN: &str = "spawn_wait";
pub const LIST_PHASE_OPEN: &str = "open_user_db";
pub const LIST_PHASE_POLICY: &str = "policy_load";
pub const LIST_PHASE_STORE: &str = "store_list";
pub const LIST_PHASE_COUNTS: &str = "tool_counts";
pub const LIST_PHASE_SUMMARIES: &str = "summaries";
pub const LIST_PHASE_SUMMARY_MAX: &str = "summary_max";

/// 冷启动（`ensure_connected` 真正去起服务器的那次）总耗时达到这个值打 warn 分段日志
/// （用户反馈装完 MCP 去能力页要等一会儿工具才出来）。连接已活着的快路径不计时。
pub const ENSURE_CONNECTED_SLOW_WARN: Duration = Duration::from_secs(3);
/// 冷启动分段日志的 key、计数名与段名。远程服务器没有子进程，不记 `spawn` 段。
pub const ENSURE_TIMING_KEY: &str = "mcp.ensure_connected";
/// 1 = 启动成功，0 = 失败（失败原因看详情 › 日志，这里不记文本）。
pub const ENSURE_COUNT_OK: &str = "ok";
pub const ENSURE_PHASE_LOCK: &str = "lock_wait";
pub const ENSURE_PHASE_ROOM: &str = "make_room";
pub const ENSURE_PHASE_PREPARE: &str = "prepare";
pub const ENSURE_PHASE_SPAWN: &str = "spawn";
pub const ENSURE_PHASE_HANDSHAKE: &str = "handshake";
pub const ENSURE_PHASE_TOOLS_LIST: &str = "tools_list";
pub const ENSURE_PHASE_SNAPSHOT: &str = "snapshot_sync";
