//! 审批卡载荷的合法性：chatCards/ruleProposalApprovalPayload.ts `parseRuleProposalApproval`、
//! chatCards/skillScriptApprovalPayload.ts `parseSkillScriptApproval`。approvalOverdue.ts 据此分出
//! `rule_proposal` / `skill_script` 两类限时；Skill 脚本卡的字段给手机审批详情用（[`skill_script`]）。

use serde_json::{Map, Value};

/// 规则提案能写的文件名（`RULE_PROPOSAL_TARGETS`）。
const RULE_PROPOSAL_TARGETS: &[&str] = &["AGENTS.md", "AGENTS.override.md"];
const TARGET_KINDS: &[&str] = &["agents", "override"];
const TARGET_BACKENDS: &[&str] = &["local", "remote"];
const HASH_PREFIX: &str = "sha256:";
const PATH_SEPARATOR: char = '/';
const BACKSLASH: char = '\\';
const COLON: char = ':';
const CURRENT_DIR: &str = ".";
const PARENT_DIR: &str = "..";
/// 必须非空的字符串字段。
const REQUIRED_FIELDS: &[&str] = &["proposal_id", "workspace_uuid", "member_id", "member_name"];
/// 必须带 `sha256:` 前缀的字段。
const HASH_FIELDS: &[&str] = &[
    "before_hash",
    "after_hash",
    "proposal_revision",
    "chain_revision",
];
/// 继承规则里必须非空的字段。
const INHERITED_REQUIRED_FIELDS: &[&str] = &["relative_path", "source_kind"];
const INHERITED_HASH_FIELD: &str = "content_hash";
const SKILL_SCRIPT_ACTION: &str = "run_script";
const SKILL_SCRIPT_REQUIRED_FIELDS: &[&str] = &["skill_name", "path"];
/// skillScriptApprovalPayload.ts L13 `RUNTIME_BY_EXTENSION`；认不出为 `Shebang`。
pub const RUNTIME_BY_EXTENSION: &[(&str, &str)] = &[
    ("py", "Python"),
    ("js", "Node.js"),
    ("mjs", "Node.js"),
    ("cjs", "Node.js"),
    ("ts", "TypeScript (tsx)"),
    ("mts", "TypeScript (tsx)"),
    ("cts", "TypeScript (tsx)"),
    ("sh", "Bash"),
    ("bash", "Bash"),
];
const RUNTIME_SHEBANG: &str = "Shebang";
const DEFAULT_TIMEOUT_SECONDS: f64 = 60.0;
const NETWORK_SOURCE_DECLARED: &str = "declared";
const EXTENSION_SEPARATOR: char = '.';

/// skillScriptApprovalPayload.ts L1 `SkillScriptApprovalPayload` 里手机卡要用的字段。
pub struct SkillScript {
    pub skill_name: String,
    pub path: String,
    pub argv: Vec<String>,
    pub runtime: &'static str,
    pub timeout_seconds: f64,
    pub network_hosts: Vec<String>,
    /// `networkSource === "declared"`（有域名且来源是声明）。
    pub declared: bool,
}

/// ruleProposalApprovalPayload.ts `stringField`：不是字符串按空串。
fn string_field<'a>(input: &'a Map<String, Value>, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("")
}

/// `isRelativeRuleTarget`：相对路径、各段非空且不是 `.` / `..`，末段是 AGENTS.md / AGENTS.override.md。
fn is_relative_rule_target(value: &str) -> bool {
    if value.is_empty()
        || value.starts_with(PATH_SEPARATOR)
        || value.contains(BACKSLASH)
        || value.contains(COLON)
    {
        return false;
    }
    let segments: Vec<&str> = value.split(PATH_SEPARATOR).collect();
    let valid = segments
        .iter()
        .all(|segment| !segment.is_empty() && *segment != CURRENT_DIR && *segment != PARENT_DIR);
    valid
        && segments
            .last()
            .is_some_and(|last| RULE_PROPOSAL_TARGETS.contains(last))
}

/// `isScopeRoot`。
fn is_scope_root(value: &str) -> bool {
    value.is_empty()
        || (!value.starts_with(PATH_SEPARATOR)
            && !value.contains(BACKSLASH)
            && !value.contains(PARENT_DIR))
}

/// `parseInheritedRules` 不为 null：数组，每项是对象且必填字段非空、哈希带前缀。
fn inherited_rules_valid(value: Option<&Value>) -> bool {
    let Some(Value::Array(items)) = value else {
        return false;
    };
    items.iter().all(|item| {
        let Value::Object(record) = item else {
            return false;
        };
        INHERITED_REQUIRED_FIELDS
            .iter()
            .all(|key| !string_field(record, key).is_empty())
            && string_field(record, INHERITED_HASH_FIELD).starts_with(HASH_PREFIX)
    })
}

/// `stringArray` 不为 null：全是字符串的数组。
fn string_array_valid(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Array(items)) if items.iter().all(Value::is_string))
}

/// `parseRuleProposalApproval(input) !== null`。
pub fn is_rule_proposal(input: &Map<String, Value>) -> bool {
    let target_path = string_field(input, "target_path");
    let diff_head = format!("--- a/{target_path}\n+++ b/{target_path}\n");
    REQUIRED_FIELDS
        .iter()
        .all(|key| !string_field(input, key).is_empty())
        && is_relative_rule_target(target_path)
        && is_scope_root(string_field(input, "scope_root"))
        && TARGET_KINDS.contains(&string_field(input, "target_kind"))
        && TARGET_BACKENDS.contains(&string_field(input, "target_backend"))
        && HASH_FIELDS
            .iter()
            .all(|key| string_field(input, key).starts_with(HASH_PREFIX))
        && string_field(input, "unified_diff").starts_with(&diff_head)
        && inherited_rules_valid(input.get("inherited_rules"))
        && string_array_valid(input.get("replaces_legacy"))
}

/// skillScriptApprovalPayload.ts L25 `asStringArray`：字符串先当 JSON 解析，取数组里的字符串项。
fn as_string_array(value: Option<&Value>) -> Vec<String> {
    let parsed = match value {
        Some(Value::String(text)) => serde_json::from_str(text).ok(),
        other => other.cloned(),
    };
    let items = parsed
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    items.filter_map(Value::as_str).map(str::to_owned).collect()
}

/// skillScriptApprovalPayload.ts L38 `parseSkillScriptApproval`。
pub fn skill_script(input: &Map<String, Value>) -> Option<SkillScript> {
    if !is_skill_script(input) {
        return None;
    }
    let path = string_field(input, "path").to_owned();
    let extension = match path.rsplit_once(EXTENSION_SEPARATOR) {
        Some((_, extension)) => extension.to_lowercase(),
        None => String::new(),
    };
    let runtime = RUNTIME_BY_EXTENSION
        .iter()
        .find(|(ext, _)| *ext == extension);
    let timeout = input.get("timeout_seconds").and_then(Value::as_f64);
    let network_hosts = as_string_array(input.get("network_hosts"));
    let source = input.get("network_hosts_source").and_then(Value::as_str);
    Some(SkillScript {
        skill_name: string_field(input, "skill_name").to_owned(),
        argv: as_string_array(input.get("argv")),
        runtime: runtime.map_or(RUNTIME_SHEBANG, |(_, runtime)| runtime),
        timeout_seconds: timeout.unwrap_or(DEFAULT_TIMEOUT_SECONDS),
        declared: !network_hosts.is_empty() && source == Some(NETWORK_SOURCE_DECLARED),
        network_hosts,
        path,
    })
}

/// `parseSkillScriptApproval(input) !== null`：`action === "run_script"`，`skill_name` / `path` 是非空串。
pub fn is_skill_script(input: &Map<String, Value>) -> bool {
    input.get("action").and_then(Value::as_str) == Some(SKILL_SCRIPT_ACTION)
        && SKILL_SCRIPT_REQUIRED_FIELDS
            .iter()
            .all(|key| !string_field(input, key).is_empty())
}
