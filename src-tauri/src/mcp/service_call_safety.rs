//! 有人值守调用按对话安全档选判定（用户 11-17 实机验收：选了「不进行安全确认」，MCP 仍弹卡）。
//!
//! 安全档以宿主为准（[`crate::thread_safety::effective`]：本轮发送兜底 ∨ 未到期的对话覆盖 ∨
//! 全局默认），sidecar 只给 thread_id。安全档开时与原来完全一样（[`evaluate`]）。

use super::constants_approval::{
    ASK_REASON_POLICY, ASK_REASON_SERVER_REQUIRES, ASK_REASON_USER_RULE, SOURCE_SAFETY_OFF,
};
use super::gateway_types::CallRequest;
use super::rules_eval::{
    ask_choices, deny_stage, evaluate, matches, RuleKind, RuleSpec, ServerApproval, ToolFacts,
    Verdict,
};
use super::service::McpService;
use super::service_call::CallContext;
use crate::thread_safety::effective;

impl McpService {
    /// 有人值守调用的判定：安全档开走 [`evaluate`]，关走 [`evaluate_safety_off`]。
    /// 第二项是安全档关仍要问时卡片上的原因（[`safety_off_reason`]），安全档开时恒为 `None`。
    pub(super) fn attended_verdict(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        facts: &ToolFacts,
        server: &ServerApproval,
    ) -> (Verdict, Option<&'static str>) {
        let root = self.user_root();
        if !effective::confirmation_enabled(&root, &request.thread_id, super::now_ms()) {
            let verdict = evaluate_safety_off(&ctx.rules, facts, server);
            let reason = match verdict {
                Verdict::Ask { .. } => safety_off_reason(&ctx.rules, facts),
                _ => None,
            };
            return (verdict, reason);
        }
        let thread_allowed = self.approvals.thread_allows(
            &request.thread_id,
            &ctx.tool.server_id,
            &ctx.tool.tool.name,
        );
        (evaluate(&ctx.rules, facts, server, thread_allowed), None)
    }
}

/// 对话安全档为「不进行安全确认」：不看服务器 approval 档与定义变化，放行（审计 `safety_off`）。
/// 不确认不等于解除禁止：deny 规则（含策略 blocked）照拦；企业策略的 ask、服务器声明每次确认的
/// 工具（硬规则 2，仍不提供「始终允许」）、用户为这个工具专门写的 ask 规则比全局的「不确认」
/// 更具体，照问（维护者 11-17 转达用户拍板）。
pub(super) fn evaluate_safety_off(
    rules: &[RuleSpec],
    facts: &ToolFacts,
    server: &ServerApproval,
) -> Verdict {
    if let Some(deny) = deny_stage(rules, facts) {
        return deny;
    }
    if safety_off_reason(rules, facts).is_some() {
        return Verdict::Ask {
            choices: ask_choices(facts, server),
            requires_interaction: facts.requires_interaction,
        };
    }
    Verdict::Allow {
        source: SOURCE_SAFETY_OFF,
    }
}

/// 安全档关时仍要问的原因：企业策略 ask 优先，其次服务器要求每次确认，再次是用户自己的 ask 规则；
/// 都没有就是 `None`。
pub(super) fn safety_off_reason(rules: &[RuleSpec], facts: &ToolFacts) -> Option<&'static str> {
    if has_ask(rules, facts, true) {
        Some(ASK_REASON_POLICY)
    } else if facts.requires_interaction {
        Some(ASK_REASON_SERVER_REQUIRES)
    } else if has_ask(rules, facts, false) {
        Some(ASK_REASON_USER_RULE)
    } else {
        None
    }
}

fn has_ask(rules: &[RuleSpec], facts: &ToolFacts, from_policy: bool) -> bool {
    rules
        .iter()
        .filter(|rule| rule.from_policy == from_policy && rule.kind == RuleKind::Ask)
        .any(|rule| matches(&rule.target, facts))
}

#[cfg(test)]
#[path = "rules_safety_off_tests.rs"]
mod tests;
