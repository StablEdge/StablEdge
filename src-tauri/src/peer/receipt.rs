//! 网关 `/secure/peer/*` 的回执 JSON：成功与业务拒绝都编码成 200 的 JSON 体。
//!
//! 业务拒绝统一为 `{ok:false, error:{code, message, retryable, candidates?}}`；`candidates`
//! 在 `create` 的目标项目解析失败时是项目（名称 + uuid，不带路径），在 `send` 的短码解析失败时
//! 是对话（完整 id、标题、所属项目、最后活跃时间）；两者不会同时出现。

use serde_json::{json, Value};

use super::create::Created;
use super::service::{PeerError, Sent};
use super::steer::SteerOutcome;
use super::target::Target;
use super::types::{delivery, WorkspaceRef, STATUS_QUEUED};

fn error_json(error: &PeerError) -> Value {
    let mut body = json!({
        "code": error.code,
        "message": error.message,
        "retryable": error.retryable(),
    });
    if !error.candidates.is_empty() {
        body["candidates"] = json!(error.candidates);
    } else if !error.thread_candidates.is_empty() {
        body["candidates"] = json!(error.thread_candidates);
    }
    json!({ "ok": false, "error": body })
}

/// 目标项目的回执字段：`workspace_uuid` / `workspace_name` 为 `null` 表示全局。
fn target_fields(target: &Target) -> Value {
    let name = |item: &Option<WorkspaceRef>| item.as_ref().map(|w| w.name.clone());
    json!({
        "workspace_uuid": target.workspace_uuid(),
        "workspace_name": name(&target.workspace),
        "source_workspace_uuid": target.source.as_ref().map(|w| w.uuid.clone()),
        "source_workspace_name": name(&target.source),
        "cross_project": target.cross_project,
    })
}

/// `/secure/peer/create/target` 的回执：只有目标项目字段。
pub fn target_json(result: &Result<Target, PeerError>) -> Value {
    match result {
        Ok(target) => {
            let mut body = target_fields(target);
            body["ok"] = json!(true);
            body
        }
        Err(error) => error_json(error),
    }
}

/// send / reply 的回执。`send` 传短码时多带 `resolved_thread_id` / `resolved_title` /
/// `resolved_workspace_uuid` / `resolved_workspace_name`，让模型看清实际发给了哪条对话。
pub fn outcome_json(result: &Result<Sent, PeerError>) -> Value {
    match result {
        Ok(sent) => {
            let mut body = json!({
                "ok": true,
                "message_id": sent.message_id,
                "chain_id": sent.chain_id,
                "to_thread_id": sent.to_thread_id,
                "hop": sent.hop,
                "status": STATUS_QUEUED,
            });
            if let Some(resolved) = &sent.resolved {
                body["resolved_thread_id"] = json!(resolved.thread_id);
                body["resolved_title"] = json!(resolved.title);
                body["resolved_workspace_uuid"] = json!(resolved.workspace_uuid);
                body["resolved_workspace_name"] = json!(resolved.workspace_name);
            }
            body
        }
        Err(error) => error_json(error),
    }
}

/// send / reply 的回执加上实际投递方式：`delivery` 为 `queue` / `steer`；请求了插话却回落为
/// 排队时另带 `steer_fallback` 原因码。*steer* 为 `None` 表示请求的就是排队。业务拒绝不加字段。
pub fn sent_json(result: &Result<Sent, PeerError>, steer: Option<SteerOutcome>) -> Value {
    let mut body = outcome_json(result);
    if result.is_err() {
        return body;
    }
    match steer {
        Some(SteerOutcome::Steered) => body["delivery"] = json!(delivery::STEER),
        Some(SteerOutcome::Queued(reason)) => {
            body["delivery"] = json!(delivery::QUEUE);
            body["steer_fallback"] = json!(reason);
        }
        None => body["delivery"] = json!(delivery::QUEUE),
    }
    body
}

/// 新建对话的回执多带 `thread_id`（模型拿到就能 `reply` / 后续 `send`）与目标项目字段。
pub fn created_json(result: &Result<Created, PeerError>) -> Value {
    match result {
        Ok(created) => {
            let mut body = target_fields(&created.target);
            body["ok"] = json!(true);
            body["thread_id"] = json!(created.thread_id);
            body["title"] = json!(created.title);
            body["model_key"] = json!(created.model_key);
            body["reasoning_effort"] = json!(created.reasoning_effort);
            body["message_id"] = json!(created.sent.message_id);
            body["chain_id"] = json!(created.sent.chain_id);
            body["status"] = json!(STATUS_QUEUED);
            body
        }
        Err(error) => error_json(error),
    }
}

#[cfg(test)]
#[path = "receipt_tests.rs"]
mod tests;
