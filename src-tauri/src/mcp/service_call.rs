//! 网关 call 的判定链路（§10.5、§10.6）：映射 → 规则 / 策略 → 有人值守出确认卡、无人值守按档位再判 →
//! 兑现审批票据 → 交给 [`super::service_exec`] 执行。
//!
//! sidecar 自报的 `unattended_profile` / `allowlist_match` 只进审计；判定只看请求里的
//! `unattended.mode` + `unattended.allowlist` 与宿主自己的规则（纵深防御）。

use super::approval::binding_hash;
use super::catalog::CatalogTool;
use super::codes::{
    McpError, McpResult, LOCAL_MCP_APPROVAL_DENIED, LOCAL_MCP_APPROVAL_REQUIRED,
    LOCAL_MCP_INVALID_ARGUMENTS, LOCAL_MCP_TOOL_NOT_FOUND,
};
use super::constants::{CALL_ARGUMENTS_MAX_BYTES, GATEWAY_ID_MAX_CHARS};
use super::constants_approval::{
    AUDIT_BLOCKED, AUDIT_DENIED, DESTINATION_SERVER_DECIDED, SOURCE_USER_DENY,
};
use super::gateway_types::{ApprovalCard, CallRequest, CallResponse};
use super::policy::McpPolicy;
use super::rules;
use super::rules_eval::{evaluate_unattended, RuleSpec, RuleTarget, ServerApproval, Verdict};
use super::service::{project_of, McpService};
use super::service_exec::Approved;
use super::text_clean::truncate_chars;
use super::types::McpServerRecord;
use serde_json::{json, Value};

/// 判定所需的全部上下文（一次 user.db 读取得到）。
pub(super) struct CallContext {
    pub tool: CatalogTool,
    pub record: McpServerRecord,
    pub policy: McpPolicy,
    pub rules: Vec<RuleSpec>,
}

fn check_request(request: &CallRequest) -> McpResult<()> {
    let too_long = |value: &str| value.is_empty() || value.chars().count() > GATEWAY_ID_MAX_CHARS;
    if too_long(request.call_id.as_str())
        || too_long(request.name.as_str())
        || too_long(request.thread_id.as_str())
    {
        return Err(McpError::new(
            LOCAL_MCP_INVALID_ARGUMENTS,
            "call_id, name and thread_id are required",
        ));
    }
    if !matches!(request.arguments, Value::Object(_) | Value::Null) {
        return Err(McpError::new(
            LOCAL_MCP_INVALID_ARGUMENTS,
            "arguments must be a JSON object",
        ));
    }
    if request.arguments.to_string().len() > CALL_ARGUMENTS_MAX_BYTES {
        return Err(McpError::new(
            LOCAL_MCP_INVALID_ARGUMENTS,
            format!("arguments exceed {CALL_ARGUMENTS_MAX_BYTES} bytes"),
        ));
    }
    Ok(())
}

/// 用户规则 + 企业策略 `toolRules`（标 `from_policy`，用户不能放宽）。
/// 全局 `mcp__*` 条目落成 [`RuleTarget::All`]：deny / ask 生效，allow 按硬规则 4 无效。
fn rule_specs(rows: &[rules::RuleRow], policy: &McpPolicy, tool: &CatalogTool) -> Vec<RuleSpec> {
    let mut specs: Vec<RuleSpec> = rows.iter().filter_map(rules::RuleRow::to_spec).collect();
    if let Some((kind, global)) = policy.tool_rule_hit(&tool.canonical, &tool.server_name) {
        specs.push(RuleSpec {
            target: if global {
                RuleTarget::All
            } else {
                RuleTarget::Tool {
                    server_id: tool.server_id.clone(),
                    tool: tool.tool.name.clone(),
                }
            },
            kind,
            paused: false,
            from_policy: true,
        });
    }
    specs
}

fn approval_card(
    ctx: &CallContext,
    approval_id: String,
    arguments: &Value,
    choices: Vec<&'static str>,
) -> ApprovalCard {
    let tool = &ctx.tool;
    let annotations = tool.annotations();
    let changed_diff = tool.changed.then(|| {
        json!({
            "previous": tool.previous.as_ref().map(|def| serde_json::to_value(def).unwrap_or(Value::Null)),
            "current": serde_json::to_value(&tool.tool).unwrap_or(Value::Null),
        })
    });
    ApprovalCard {
        approval_id,
        server: tool.server_name.clone(),
        scope: tool.scope.clone(),
        tool: tool.canonical.clone(),
        title: tool.tool.title.clone(),
        arguments: arguments.clone(),
        destination: (annotations.open_world == Some(true))
            .then(|| DESTINATION_SERVER_DECIDED.to_owned()),
        annotations,
        annotations_self_reported: true,
        changed_diff,
        choices,
        requires_user_interaction: tool.requires_interaction(),
        ask_reason: None,
    }
}

impl McpService {
    async fn call_context(&self, request: &CallRequest) -> McpResult<CallContext> {
        let thread_id = request.thread_id.clone();
        let name = request.name.clone();
        self.db(move |conn| {
            let policy = super::policy::load(conn)?;
            let project = project_of(conn, Some(&thread_id))?;
            let catalog = super::catalog::load(conn, &policy, project.as_deref())?;
            let tool = catalog.tool(&name).cloned().ok_or_else(|| {
                McpError::new(
                    LOCAL_MCP_TOOL_NOT_FOUND,
                    format!("MCP tool `{name}` is not available (unknown, disabled, blocked or awaiting confirmation)"),
                )
            })?;
            let record = catalog
                .server(&tool.server_id)
                .map(|server| server.record.clone())
                .ok_or_else(|| McpError::not_found(&tool.server_name))?;
            let rows = rules::list_for_server(conn, &tool.server_id)?;
            let rules = rule_specs(&rows, &policy, &tool);
            Ok(CallContext { tool, record, policy, rules })
        })
        .await
    }

    /// `/secure/mcp/call` 入口：永远返回三态之一，不抛 HTTP 错误（宿主内部错误也折成 `status:error`）。
    pub async fn call(&self, request: CallRequest) -> CallResponse {
        match self.call_inner(&request).await {
            Ok(response) => response,
            Err(error) => {
                tracing::info!(
                    call_id = %request.call_id,
                    turn_id = request.turn_id.as_deref().unwrap_or_default(),
                    code = error.code,
                    "mcp call rejected"
                );
                CallResponse::error(&error)
            }
        }
    }

    async fn call_inner(&self, request: &CallRequest) -> McpResult<CallResponse> {
        check_request(request)?;
        let ctx = self.call_context(request).await?;
        let arguments = if request.arguments.is_null() {
            json!({})
        } else {
            request.arguments.clone()
        };
        let facts = ctx.tool.facts();
        if let Some(unattended) = &request.unattended {
            if request
                .unattended_profile
                .as_deref()
                .is_some_and(|p| p != unattended.mode)
            {
                tracing::warn!(call_id = %request.call_id, "unattended_profile differs from unattended.mode; using mode");
            }
            let verdict = evaluate_unattended(
                &ctx.rules,
                &facts,
                ctx.record.draft.trust_read_only_hint,
                &unattended.mode,
                &unattended.allowlist,
            );
            return match verdict {
                Verdict::Allow { source } => {
                    let source = match request.allowlist_match.as_deref() {
                        Some(level) => {
                            format!("{source}:{}", truncate_chars(level, GATEWAY_ID_MAX_CHARS))
                        }
                        None => source.to_owned(),
                    };
                    Ok(self
                        .execute(request, &ctx, arguments, Approved { source })
                        .await)
                }
                Verdict::Ask { .. } => {
                    let error = McpError::new(
                        LOCAL_MCP_APPROVAL_REQUIRED,
                        "this MCP tool is not allowed for unattended runs; add it to the task allowlist",
                    );
                    self.audit_rejected(
                        request,
                        &ctx,
                        &arguments,
                        AUDIT_BLOCKED,
                        "unattended",
                        &error,
                    )
                    .await;
                    Err(error)
                }
                Verdict::Deny { code, source } => {
                    self.deny(request, &ctx, &arguments, code, source).await
                }
            };
        }
        let server = ServerApproval {
            approval: ctx.record.draft.approval.clone(),
            trust_read_only_hint: ctx.record.draft.trust_read_only_hint,
            allow_persistent: ctx.policy.allow_persistent_approval,
        };
        // 对话安全档关时不弹卡（deny 与企业策略照旧），见 service_call_safety。
        let (verdict, ask_reason) = self.attended_verdict(request, &ctx, &facts, &server);
        match verdict {
            Verdict::Allow { source } => Ok(self
                .execute(
                    request,
                    &ctx,
                    arguments,
                    Approved {
                        source: source.to_owned(),
                    },
                )
                .await),
            Verdict::Deny { code, source } => {
                self.deny(request, &ctx, &arguments, code, source).await
            }
            Verdict::Ask { choices, .. } => {
                let binding = binding_hash(&request.call_id, &request.name, &arguments);
                if let Some(decision) = &request.approval {
                    if let Some(source) = self
                        .apply_decision(request, &ctx, &binding, decision)
                        .await?
                    {
                        return Ok(self
                            .execute(request, &ctx, arguments, Approved { source })
                            .await);
                    }
                    return self
                        .deny(
                            request,
                            &ctx,
                            &arguments,
                            LOCAL_MCP_APPROVAL_DENIED,
                            SOURCE_USER_DENY,
                        )
                        .await;
                }
                let approval_id =
                    self.approvals
                        .issue(binding, &request.thread_id, choices.clone());
                let mut card = approval_card(&ctx, approval_id, &arguments, choices);
                card.ask_reason = ask_reason;
                Ok(CallResponse::ApprovalRequired {
                    approval: Box::new(card),
                })
            }
        }
    }

    async fn deny(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        arguments: &Value,
        code: &'static str,
        source: &str,
    ) -> McpResult<CallResponse> {
        let error = McpError::new(
            code,
            format!("MCP tool `{}` was not allowed", ctx.tool.canonical),
        );
        let verdict = if code == LOCAL_MCP_APPROVAL_DENIED {
            AUDIT_DENIED
        } else {
            AUDIT_BLOCKED
        };
        self.audit_rejected(request, ctx, arguments, verdict, source, &error)
            .await;
        Err(error)
    }
}

#[cfg(test)]
#[path = "service_call_tests.rs"]
mod tests;
