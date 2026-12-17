RULE_PROPOSAL_TOOL_NAME = "rule_proposal"
RULE_PROPOSAL_METADATA_KEY = "rule_proposal_attestation"
RULE_PROPOSAL_APPROVAL_KIND = "rule_proposal_approval"
RULE_PROPOSAL_APPROVAL_SCOPE = "single_call"
RULE_PROPOSAL_POLICY_VERSION = 2
RULE_PROPOSAL_RECEIPT_TTL_MS = 2 * 60 * 1000
RULE_PROPOSAL_ROUTE_PREVIEW = "/secure/rule-proposal/preview"
RULE_PROPOSAL_ROUTE_INSPECT = "/secure/rule-proposal/inspect"
RULE_PROPOSAL_ROUTE_DECIDE = "/secure/rule-proposal/decide"
RULE_PROPOSAL_ROUTE_TIMEOUT = "/secure/rule-proposal/timeout"
RULE_PROPOSAL_TIMEOUT_SECONDS = 30.0
RULE_PROPOSAL_TARGET = "AGENTS.md"
RULE_PROPOSAL_OVERRIDE_TARGET = "AGENTS.override.md"
# 项目规则文件名的唯一名单（casefold 后比较，`agents.md` 等同 `AGENTS.md`）；已退役的
# `AGENT.md` / `agent.md` 不在其中，可用普通文件工具写入。值必须与 Rust
# `src-tauri/src/security/rule_proposal/constants.rs::FORMAL_FILE_NAMES` 一致。
RULE_PROPOSAL_PROTECTED_FILE_NAMES = frozenset(
    {
        RULE_PROPOSAL_TARGET.casefold(),
        RULE_PROPOSAL_OVERRIDE_TARGET.casefold(),
    }
)
RULE_PROPOSAL_BYPASS_ERROR = "RULE_PROPOSAL_BYPASS_DENIED"
