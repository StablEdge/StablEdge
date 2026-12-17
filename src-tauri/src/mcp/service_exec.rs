//! 已放行调用的执行（§8.6）：参数校验 → 取连接 → 可取消的调用任务 → 结果整理 → 审计（§14.3）。
//!
//! 调用任务按 `call_id` 登记取消句柄；sidecar 断开 HTTP（handler future 被丢弃）时
//! [`CallGuard`] 同样会中止任务，连接层随之向服务器发 `notifications/cancelled`。
//! 同一 `call_id` 还登记一个进度槽位（§8.6）：服务器的 `notifications/progress` 写进去，
//! sidecar 经 `/secure/mcp/progress` 轮询后发 `mcp_tool_progress`；进度同时重置空闲超时（见 `client/call.rs`）。

use super::audit::{self, AuditEntry};
use super::client::progress::ProgressSlot;
use super::client::Connection;
use super::codes::{
    McpError, LOCAL_MCP_AUTH_REQUIRED, LOCAL_MCP_CANCELLED, LOCAL_MCP_INVALID_ARGUMENTS,
};
use super::constants_approval::{AUDIT_APPROVED, SOURCE_SAFETY_OFF, SOURCE_SERVER_RULE};
use super::gateway_types::{CallRequest, CallResponse};
use super::result;
use super::schema_check;
use super::service::McpService;
use super::service_call::CallContext;
use super::service_oauth_token::is_oauth;
use crate::security::secret_env::mask::Masker;
use futures_util::future::{AbortHandle, Abortable};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 放行来源（审计 `approval_source`）。
pub(super) struct Approved {
    pub source: String,
}

/// 结束（含被丢弃）时中止调用任务并从调用表摘除。
struct CallGuard<'a> {
    service: &'a McpService,
    call_id: String,
    handle: AbortHandle,
}

impl Drop for CallGuard<'_> {
    fn drop(&mut self) {
        self.handle.abort();
        // 同一 call_id 已在登记时排重，这里的条目一定是本次调用的（或已被 cancel 摘掉）。
        self.service
            .calls
            .lock()
            .expect("mcp calls lock poisoned")
            .remove(&self.call_id);
        self.service
            .progress
            .lock()
            .expect("mcp progress lock poisoned")
            .remove(&self.call_id);
    }
}

fn args_digest(arguments: &Value) -> (String, i64) {
    let bytes = serde_jcs::to_vec(arguments).unwrap_or_else(|_| arguments.to_string().into_bytes());
    (
        super::sha256_hex(&bytes),
        i64::try_from(bytes.len()).unwrap_or(i64::MAX),
    )
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

impl McpService {
    pub(super) async fn execute(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        arguments: Value,
        approved: Approved,
    ) -> CallResponse {
        let started = Instant::now();
        let outcome = self.run_call(request, ctx, arguments.clone()).await;
        let (mut response, result_bytes, error_code) = match outcome {
            Ok((response, bytes)) => (response, bytes, None),
            Err(error) => (CallResponse::error(&error), 0, Some(error.code.to_owned())),
        };
        // 前端工具卡据此标「未开安全确认，自动放行」/「按服务器放行」。
        if let CallResponse::Ok {
            safety_auto_allowed,
            server_rule_allowed,
            ..
        } = &mut response
        {
            *safety_auto_allowed = approved.source == SOURCE_SAFETY_OFF;
            *server_rule_allowed = approved.source == SOURCE_SERVER_RULE;
        }
        let (args_sha256, args_bytes) = args_digest(&arguments);
        let duration_ms = millis(started.elapsed());
        // `mcp_audit` 没有 turn 列；turn_id 进日志，按 call_id 与审计行对上。
        tracing::info!(
            call_id = %request.call_id,
            turn_id = request.turn_id.as_deref().unwrap_or_default(),
            server_id = %ctx.tool.server_id,
            duration_ms,
            error_code = error_code.as_deref().unwrap_or_default(),
            "mcp call finished"
        );
        self.write_audit(AuditEntry {
            at_ms: super::now_ms(),
            server_id: ctx.tool.server_id.clone(),
            tool: ctx.tool.tool.name.clone(),
            thread_id: Some(request.thread_id.clone()),
            call_id: Some(request.call_id.clone()),
            args_sha256,
            args_bytes,
            result_bytes: i64::try_from(result_bytes).unwrap_or(i64::MAX),
            duration_ms,
            approval: AUDIT_APPROVED.to_owned(),
            approval_source: approved.source,
            error_code,
        })
        .await;
        response
    }

    async fn run_call(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        arguments: Value,
    ) -> Result<(CallResponse, usize), McpError> {
        let problems = schema_check::validate(&ctx.tool.tool.input_schema, &arguments);
        if !problems.is_empty() {
            return Err(McpError::new(
                LOCAL_MCP_INVALID_ARGUMENTS,
                problems.join("; "),
            ));
        }
        let server_id = &ctx.tool.server_id;
        let conn = self.ensure_connected(server_id).await?;
        let digest = self.bearer_digest(server_id);
        let first = self
            .call_once(request, ctx, arguments.clone(), conn.clone())
            .await;
        let (value, masker) = match first {
            // 声明了 OAuth 的服务器调用中途 401：单飞刷新一次、按新令牌重连、再调一次；仍 401 标需要登录。
            Err(error) if error.code == LOCAL_MCP_AUTH_REQUIRED && is_oauth(&ctx.record) => {
                let retry_conn = self
                    .reconnect_after_401(&ctx.record, &conn, digest.as_deref())
                    .await?;
                drop(conn);
                let second = self
                    .call_once(request, ctx, arguments, retry_conn.clone())
                    .await;
                if matches!(&second, Err(error) if error.code == LOCAL_MCP_AUTH_REQUIRED) {
                    self.drop_connection_if(server_id, &retry_conn).await;
                    self.mark_needs_auth(server_id);
                }
                second?
            }
            other => other?,
        };
        let shaped = result::shape(&value, ctx.record.draft.output_token_limit, &masker)?;
        Ok((shaped.response, shaped.result_bytes))
    }

    /// 在给定连接上执行一次调用（登记取消句柄与进度槽位）；返回结果与该连接的打码器。
    async fn call_once(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        arguments: Value,
        conn: Arc<Connection>,
    ) -> Result<(Value, Arc<Masker>), McpError> {
        let server_id = &ctx.tool.server_id;
        let masker = conn.masker();
        let (handle, registration) = AbortHandle::new_pair();
        {
            let mut calls = self.calls.lock().expect("mcp calls lock poisoned");
            if calls.contains_key(&request.call_id) {
                return Err(McpError::new(
                    LOCAL_MCP_INVALID_ARGUMENTS,
                    "a call with this call_id is already running",
                ));
            }
            calls.insert(request.call_id.clone(), handle.clone());
        }
        let progress = ProgressSlot::default();
        self.progress
            .lock()
            .expect("mcp progress lock poisoned")
            .insert(request.call_id.clone(), progress.clone());
        let _guard = CallGuard {
            service: self,
            call_id: request.call_id.clone(),
            handle,
        };
        let timeout = Duration::from_secs(u64::from(ctx.record.draft.tool_timeout_sec));
        let tool_name = ctx.tool.tool.name.clone();
        let task_conn = conn.clone();
        let task = crate::runtime::spawn_background(Abortable::new(
            async move {
                task_conn
                    .call(&tool_name, arguments, timeout, progress)
                    .await
            },
            registration,
        ));
        let joined = task.await;
        drop(conn);
        self.with_runtime(server_id, |rt| rt.last_used = Instant::now());
        let value = match joined {
            Ok(Ok(result)) => result?,
            Ok(Err(_aborted)) => {
                return Err(McpError::new(
                    LOCAL_MCP_CANCELLED,
                    "the MCP call was cancelled",
                ))
            }
            Err(error) => {
                return Err(McpError::new(
                    LOCAL_MCP_CANCELLED,
                    format!("the MCP call task ended: {error}"),
                ))
            }
        };
        Ok((value, masker))
    }

    /// 未执行的调用（拒绝 / 拦截 / 无人值守不允许）也记审计，结果大小为 0。
    pub(super) async fn audit_rejected(
        &self,
        request: &CallRequest,
        ctx: &CallContext,
        arguments: &Value,
        approval: &str,
        source: &str,
        error: &McpError,
    ) {
        let (args_sha256, args_bytes) = args_digest(arguments);
        self.write_audit(AuditEntry {
            at_ms: super::now_ms(),
            server_id: ctx.tool.server_id.clone(),
            tool: ctx.tool.tool.name.clone(),
            thread_id: Some(request.thread_id.clone()),
            call_id: Some(request.call_id.clone()),
            args_sha256,
            args_bytes,
            result_bytes: 0,
            duration_ms: 0,
            approval: approval.to_owned(),
            approval_source: source.to_owned(),
            error_code: Some(error.code.to_owned()),
        })
        .await;
    }

    /// 审计写失败只记日志，不影响调用结果；顺带按保留期清理。
    async fn write_audit(&self, entry: AuditEntry) {
        let result = self
            .db(move |conn| {
                audit::record(conn, &entry)?;
                audit::prune(conn, entry.at_ms).map(|_| ())
            })
            .await;
        if let Err(error) = result {
            tracing::warn!(code = error.code, "mcp audit write failed");
        }
    }
}
