//! 审批票据兑现与用户选择落地（§10.5）：本次允许 / 本对话允许 / 始终允许（工具或服务器）/ 拒绝。

use super::approval::Redeem;
use super::codes::{McpError, McpResult, LOCAL_MCP_APPROVAL_REQUIRED, LOCAL_MCP_INVALID_ARGUMENTS};
use super::constants::APPROVAL_NOTE_MAX_CHARS;
use super::constants_approval::{SOURCE_USER_ALWAYS, SOURCE_USER_ONCE, SOURCE_USER_THREAD};
use super::constants_text::{
    CHOICE_ALWAYS_SERVER, CHOICE_ALWAYS_TOOL, CHOICE_DENY, CHOICE_ONCE, CHOICE_THREAD,
};
use super::gateway_types::{ApprovalDecision, CallRequest};
use super::rules::{self, NewRule};
use super::rules_eval::RuleKind;
use super::service::McpService;
use super::service_call::CallContext;
use super::text_clean::truncate_chars;

impl McpService {
    /// 兑现票据并落实用户选择；`Ok(None)` = 用户拒绝。票据无效（过期 / 篡改 / 不认识）报
    /// `LOCAL_MCP_APPROVAL_REQUIRED`，sidecar 不带 approval 重发即可拿到新卡。
    pub(super) async fn apply_decision(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        binding: &str,
        decision: &ApprovalDecision,
    ) -> McpResult<Option<String>> {
        let choices = match self.approvals.redeem(
            &decision.approval_id,
            binding,
            &request.thread_id,
        ) {
            Redeem::Valid { choices } => choices,
            other => {
                tracing::info!(call_id = %request.call_id, ?other, "mcp approval ticket rejected");
                return Err(McpError::new(
                    LOCAL_MCP_APPROVAL_REQUIRED,
                    "approval is missing, expired or does not match this call; request a new approval",
                ));
            }
        };
        let Some(choice) = choices
            .iter()
            .copied()
            .find(|choice| *choice == decision.decision)
        else {
            return Err(McpError::new(
                LOCAL_MCP_INVALID_ARGUMENTS,
                "this approval choice was not offered",
            ));
        };
        let tool = &ctx.tool;
        let source = match choice {
            CHOICE_ONCE => SOURCE_USER_ONCE,
            CHOICE_THREAD => {
                self.approvals.allow_in_thread(
                    &request.thread_id,
                    &tool.server_id,
                    &tool.tool.name,
                );
                SOURCE_USER_THREAD
            }
            CHOICE_ALWAYS_TOOL | CHOICE_ALWAYS_SERVER => {
                self.persist_allow(ctx, choice == CHOICE_ALWAYS_TOOL)
                    .await?;
                SOURCE_USER_ALWAYS
            }
            CHOICE_DENY => {
                if let Some(note) = &decision.note {
                    tracing::info!(call_id = %request.call_id, note = %truncate_chars(note, APPROVAL_NOTE_MAX_CHARS), "mcp call denied by user");
                }
                return Ok(None);
            }
            _ => {
                return Err(McpError::new(
                    LOCAL_MCP_INVALID_ARGUMENTS,
                    "unknown approval choice",
                ))
            }
        };
        Ok(Some(source.to_owned()))
    }

    async fn persist_allow(&self, ctx: &CallContext, tool_level: bool) -> McpResult<()> {
        let server_id = ctx.tool.server_id.clone();
        let project = ctx.record.draft.project_id.clone();
        let targets = allow_targets(ctx, tool_level);
        self.db(move |conn| {
            let now = super::now_ms();
            for target in &targets {
                let rule = NewRule {
                    server_id: &server_id,
                    project_id: project.as_deref(),
                    pattern: &target.pattern,
                    tool_name: target.tool_name.as_deref(),
                    kind: RuleKind::Allow,
                };
                rules::upsert(conn, &rule, now)?;
            }
            Ok(())
        })
        .await
    }
}

/// 一条要写的 allow 规则：`tool_name = None` 是服务器级。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct AllowTarget {
    pub pattern: String,
    pub tool_name: Option<String>,
}

/// 「始终允许」要写哪些规则：此工具只写工具级一条；此服务器只写服务器级一条——它覆盖该服务器
/// 全部工具（含破坏性、未声明注解、以后新增的，各审批档一样，硬规则 1），不再另补工具级规则。
pub(super) fn allow_targets(ctx: &CallContext, tool_level: bool) -> Vec<AllowTarget> {
    let server_name = &ctx.tool.server_name;
    if tool_level {
        return vec![AllowTarget {
            pattern: rules::display_pattern(server_name, Some(ctx.tool.canonical.as_str())),
            tool_name: Some(ctx.tool.tool.name.clone()),
        }];
    }
    vec![AllowTarget {
        pattern: rules::display_pattern(server_name, None),
        tool_name: None,
    }]
}
