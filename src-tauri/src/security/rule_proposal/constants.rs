//! 规则提案稳定值；跨进程值由本文件作为唯一真相源登记。

pub const TARGET_FILE_NAME: &str = "AGENTS.md";
pub const OVERRIDE_FILE_NAME: &str = "AGENTS.override.md";
/// 项目规则文件名的唯一名单，按同目录生效优先级排列（override 在前）。
/// 加载、写保护、shell 拦截与规则管理共用；识别时大小写不敏感（见 `names.rs`），
/// 写入目标必须是精确拼写。值必须与 Python
/// `python/app/tools/rule_proposal_constants.py::RULE_PROPOSAL_PROTECTED_FILE_NAMES` 一致。
pub const FORMAL_FILE_NAMES: [&str; 2] = [OVERRIDE_FILE_NAME, TARGET_FILE_NAME];
/// 已退役的旧文件名（大小写不敏感，含 `agent.md`）：不加载、不受保护；
/// 规则管理页只读列出并提示改名为 `AGENTS.md`。
pub const RETIRED_FILE_NAME: &str = "AGENT.md";
/// 旧版规则目录（计划 0.5.0 退役）：只在成员根下识别其中的 `AGENTS.md`。
pub const LEGACY_RULE_DIR: &str = ".stabledge";
pub const HASH_PREFIX: &str = "sha256:";
pub const STATUS_PENDING: &str = "pending";
pub const STATUS_APPLIED: &str = "applied";
pub const STATUS_DENIED: &str = "denied";
pub const STATUS_EXPIRED: &str = "expired";
pub const STATUS_STALE: &str = "stale";
pub const STATUS_REVERTED: &str = "reverted";
pub const STATUS_FAILED: &str = "failed";
pub const DECISION_APPLY: &str = "apply";
pub const DECISION_DENY: &str = "deny";
pub const DECISION_REVERT: &str = "revert";
pub const AUDIT_PREVIEW: &str = "preview";
pub const AUDIT_DECISION: &str = "decision";
pub const AUDIT_APPLY: &str = "apply";
pub const AUDIT_REVERT: &str = "revert";
pub const AUDIT_TIMEOUT: &str = "timeout";
pub const RESULT_OK: &str = "ok";
pub const RESULT_STALE: &str = "stale";
pub const RESULT_FAILED: &str = "failed";
pub const RESULT_EXPIRED: &str = "expired";
pub const ERROR_NOT_FOUND: &str = "RULE_PROPOSAL_NOT_FOUND";
pub const ERROR_STALE: &str = "RULE_PROPOSAL_STALE";
pub const ERROR_ALREADY_DECIDED: &str = "RULE_PROPOSAL_ALREADY_DECIDED";
pub const ERROR_SCOPE_INVALID: &str = "RULE_PROPOSAL_SCOPE_INVALID";
pub const ERROR_APPLY_FAILED: &str = "RULE_PROPOSAL_APPLY_FAILED";
pub const ERROR_RECEIPT_INVALID: &str = "RULE_PROPOSAL_RECEIPT_INVALID";
pub const ERROR_RECEIPT_REPLAYED: &str = "RULE_PROPOSAL_RECEIPT_REPLAYED";
pub const ERROR_BYPASS_DENIED: &str = "RULE_PROPOSAL_BYPASS_DENIED";
pub const ERROR_STORAGE_UNAVAILABLE: &str = "RULE_PROPOSAL_STORAGE_UNAVAILABLE";
pub const POLICY_VERSION: u32 = 2;
pub const BINDING_VERSION: u32 = 2;
pub const SOURCE_LAYER_WORKSPACE: &str = "workspace";
pub const TARGET_KIND_AGENTS: &str = "agents";
pub const TARGET_KIND_OVERRIDE: &str = "override";
pub const TARGET_BACKEND_LOCAL: &str = "local";
pub const TARGET_BACKEND_REMOTE: &str = "remote";
pub const MAX_CONTENT_BYTES: usize = 32 * 1024;
// 最长 360 秒人工审批后仍为 receipt 的签发与消费保留至少 60 秒。
pub const PROPOSAL_TTL_MS: i64 = 7 * 60 * 1000;
