//! 调用审批判定（§10.5 有人值守、§10.6 无人值守）。纯函数，不碰数据库，便于穷举测试。
//!
//! 顺序固定 **deny → ask → allow**。硬规则：
//! 1. 服务器级 allow（「始终允许此服务器全部工具」）覆盖该服务器全部工具，包括破坏性、
//!    未声明注解的工具，各审批档一样（用户 11-17 定：点了全部就是全部），来源记 `server_rule`；
//!    定义变化时照样先问，deny / ask 规则仍优先；
//! 2. `requiresUserInteraction` 的工具每次确认，不提供任何「允许后续」选项；
//! 3. 企业策略禁止持久允许时只剩「允许本次 / 本对话内允许」；
//! 4. allow 必须锚定具体服务器：`mcp__*` 的 allow 无效，deny 可以。

use super::codes::{LOCAL_MCP_APPROVAL_DENIED, LOCAL_MCP_POLICY_BLOCKED};
use super::constants_approval::{
    SOURCE_DENY_RULE, SOURCE_POLICY, SOURCE_READ_ONLY_HINT, SOURCE_RULE, SOURCE_SERVER_RULE,
    SOURCE_THREAD_ALLOWANCE, SOURCE_UNATTENDED,
};
use super::constants_text::{
    ALLOWLIST_PREFIX, ALLOWLIST_SEPARATOR, APPROVAL_WRITES, CHOICE_ALWAYS_SERVER,
    CHOICE_ALWAYS_TOOL, CHOICE_DENY, CHOICE_ONCE, CHOICE_THREAD, RULE_WILDCARD, TOOL_NAME_PREFIX,
    TOOL_NAME_SEPARATOR, UNATTENDED_FULL, UNATTENDED_READ_ONLY, UNATTENDED_WORKSPACE_WRITE,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuleKind {
    Allow,
    Ask,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleTarget {
    /// 所有 MCP 工具（只有 deny / ask 有效）。
    All,
    Server {
        server_id: String,
    },
    Tool {
        server_id: String,
        tool: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleSpec {
    pub target: RuleTarget,
    pub kind: RuleKind,
    pub paused: bool,
    /// 来自企业策略 `toolRules`：用户不能放宽，命中 deny 报 `LOCAL_MCP_POLICY_BLOCKED`。
    pub from_policy: bool,
}

/// 被判定工具的事实（注解均为服务器自报）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolFacts {
    pub server_id: String,
    pub server_name: String,
    pub tool: String,
    /// 规范名里的工具段（`mcp__<server>__<这一段>`）。
    pub canonical_tool: String,
    pub read_only_hint: Option<bool>,
    pub destructive_hint: Option<bool>,
    pub requires_interaction: bool,
    /// 定义相对已确认快照有变化：该工具的「始终允许」暂停。
    pub changed: bool,
}

/// 规范缺省 `destructiveHint = true`；只读工具不算破坏性。无人值守判定用（服务器级 allow 不看它）。
pub fn is_destructive(read_only_hint: Option<bool>, destructive_hint: Option<bool>) -> bool {
    read_only_hint != Some(true) && destructive_hint != Some(false)
}

impl ToolFacts {
    pub fn destructive(&self) -> bool {
        is_destructive(self.read_only_hint, self.destructive_hint)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerApproval {
    pub approval: String,
    pub trust_read_only_hint: bool,
    pub allow_persistent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Allow {
        source: &'static str,
    },
    Ask {
        choices: Vec<&'static str>,
        requires_interaction: bool,
    },
    Deny {
        code: &'static str,
        source: &'static str,
    },
}

pub(super) fn matches(target: &RuleTarget, facts: &ToolFacts) -> bool {
    match target {
        RuleTarget::All => true,
        RuleTarget::Server { server_id } => *server_id == facts.server_id,
        RuleTarget::Tool { server_id, tool } => {
            *server_id == facts.server_id && *tool == facts.tool
        }
    }
}

/// 各条判定共用的前段：deny 规则（含策略 blocked）。
pub(super) fn deny_stage(rules: &[RuleSpec], facts: &ToolFacts) -> Option<Verdict> {
    let hits: Vec<&RuleSpec> = rules
        .iter()
        // 暂停只针对放宽类规则；deny 暂停了也照样生效（收紧永远安全）。
        .filter(|rule| rule.kind == RuleKind::Deny && matches(&rule.target, facts))
        .collect();
    // 策略命中优先：错误码要告诉模型「组织禁止」而不是「用户拒绝」。
    if hits.iter().any(|rule| rule.from_policy) {
        return Some(Verdict::Deny {
            code: LOCAL_MCP_POLICY_BLOCKED,
            source: SOURCE_POLICY,
        });
    }
    (!hits.is_empty()).then_some(Verdict::Deny {
        code: LOCAL_MCP_APPROVAL_DENIED,
        source: SOURCE_DENY_RULE,
    })
}

pub(super) fn ask_choices(facts: &ToolFacts, server: &ServerApproval) -> Vec<&'static str> {
    if facts.requires_interaction {
        return vec![CHOICE_ONCE, CHOICE_DENY];
    }
    let mut choices = vec![CHOICE_ONCE, CHOICE_THREAD];
    if server.allow_persistent {
        choices.push(CHOICE_ALWAYS_TOOL);
        choices.push(CHOICE_ALWAYS_SERVER);
    }
    choices.push(CHOICE_DENY);
    choices
}

/// 有人值守判定。`thread_allowed`：本对话内已对该工具点过「本对话内允许」。
pub fn evaluate(
    rules: &[RuleSpec],
    facts: &ToolFacts,
    server: &ServerApproval,
    thread_allowed: bool,
) -> Verdict {
    if let Some(deny) = deny_stage(rules, facts) {
        return deny;
    }
    let ask = Verdict::Ask {
        choices: ask_choices(facts, server),
        requires_interaction: facts.requires_interaction,
    };
    let forced_ask = facts.requires_interaction
        || rules
            .iter()
            .any(|rule| rule.kind == RuleKind::Ask && matches(&rule.target, facts));
    if forced_ask || facts.changed {
        return ask;
    }
    if thread_allowed {
        return Verdict::Allow {
            source: SOURCE_THREAD_ALLOWANCE,
        };
    }
    // 企业禁止持久允许时，已存在的「始终允许」也一并失效（硬规则 3）。
    let persistent_ok = |rule: &&RuleSpec| rule.from_policy || server.allow_persistent;
    // 同时命中工具级与服务器级时，审计记更具体的工具级来源。
    let allowed = rules
        .iter()
        .filter(|rule| rule.kind == RuleKind::Allow && !rule.paused)
        .filter(persistent_ok)
        .filter(|rule| matches(&rule.target, facts))
        .filter_map(allow_source)
        .min_by_key(|source| *source == SOURCE_SERVER_RULE);
    if let Some(source) = allowed {
        return Verdict::Allow { source };
    }
    if server.approval == APPROVAL_WRITES
        && server.trust_read_only_hint
        && facts.read_only_hint == Some(true)
    {
        return Verdict::Allow {
            source: SOURCE_READ_ONLY_HINT,
        };
    }
    ask
}

/// 命中的 allow 规则记哪个来源；`mcp__*` 这类不锚定服务器的 allow 无效（硬规则 4）。
fn allow_source(rule: &RuleSpec) -> Option<&'static str> {
    match (&rule.target, rule.from_policy) {
        (RuleTarget::All, _) => None,
        (_, true) => Some(SOURCE_POLICY),
        (RuleTarget::Server { .. }, false) => Some(SOURCE_SERVER_RULE),
        (RuleTarget::Tool { .. }, false) => Some(SOURCE_RULE),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListHit {
    None,
    Server,
    Tool,
}

/// 解析一条白名单：`mcp:<server>/<tool|*>`，或规范名 `mcp__<server>__<tool|*>`。
fn parse_allow_entry(entry: &str) -> Option<(&str, &str)> {
    let entry = entry.trim();
    if let Some(rest) = entry.strip_prefix(ALLOWLIST_PREFIX) {
        let (server, tool) = rest.split_once(ALLOWLIST_SEPARATOR)?;
        return (!server.is_empty() && !tool.is_empty()).then_some((server, tool));
    }
    let rest = entry.strip_prefix(TOOL_NAME_PREFIX)?;
    let (server, tool) = rest.split_once(TOOL_NAME_SEPARATOR)?;
    (!server.is_empty() && !tool.is_empty()).then_some((server, tool))
}

fn allowlist_hit(allowlist: &[String], facts: &ToolFacts) -> ListHit {
    let mut best = ListHit::None;
    for (server, tool) in allowlist
        .iter()
        .filter_map(|entry| parse_allow_entry(entry))
    {
        if server != facts.server_name {
            continue;
        }
        if tool == RULE_WILDCARD {
            if best == ListHit::None {
                best = ListHit::Server;
            }
        } else if tool == facts.tool || tool == facts.canonical_tool {
            return ListHit::Tool;
        }
    }
    best
}

/// 无人值守判定（§10.6）：只看任务白名单，不看用户的「始终允许」，也不排队等人。
/// `Ask` 在这里意味着 `LOCAL_MCP_APPROVAL_REQUIRED`。
pub fn evaluate_unattended(
    rules: &[RuleSpec],
    facts: &ToolFacts,
    trust_read_only_hint: bool,
    mode: &str,
    allowlist: &[String],
) -> Verdict {
    if let Some(deny) = deny_stage(rules, facts) {
        return deny;
    }
    let required = Verdict::Ask {
        choices: Vec::new(),
        requires_interaction: facts.requires_interaction,
    };
    let policy_ask = rules
        .iter()
        .any(|rule| rule.kind == RuleKind::Ask && matches(&rule.target, facts));
    if facts.requires_interaction || facts.changed || policy_ask {
        return required;
    }
    let hit = allowlist_hit(allowlist, facts);
    let listed = hit != ListHit::None;
    let allowed = match mode {
        UNATTENDED_READ_ONLY => {
            listed && trust_read_only_hint && facts.read_only_hint == Some(true)
        }
        UNATTENDED_WORKSPACE_WRITE => listed && !facts.destructive(),
        UNATTENDED_FULL => hit == ListHit::Tool || (listed && !facts.destructive()),
        _ => false,
    };
    if allowed {
        Verdict::Allow {
            source: SOURCE_UNATTENDED,
        }
    } else {
        required
    }
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "rules_shared_tests.rs"]
mod shared_tests;

#[cfg(test)]
#[path = "rules_server_allow_tests.rs"]
mod server_allow_tests;
