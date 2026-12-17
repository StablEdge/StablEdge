//! `/secure/issue/exec-gate` — sidecar 问「这个会话能不能用某类间接执行工具」。
//!
//! sidecar 拼工具列表与执行工具前各问一次；判定全在 [`crate::issues::indirect_gate`]，
//! sidecar 不自己猜。请求 `{thread_id?, action}`，`action` 取
//! [`crate::issues::indirect_gate::IndirectAction`] 的 wire 值，认不出按参数错误（400）拒绝。
//! 判定结果总是 200：`{allowed: true}` 或 `{allowed: false, code, message}`，`code` 是
//! `ISSUE_INDIRECT_EXEC_DENIED` 或对应的 `ISSUE_GATE_*`。sidecar 拿不到 200 一律按拒绝处理。
//! Q315：`action` 也可以是执行封顶类别（`oneshot`、`browser`、`web_fetch`、`mcp_call` …），
//! 只问封顶；拒绝码为 `ISSUE_EXEC_CAP_DENIED`。间接执行动作先过封顶再过间接执行守门。
//! Q-49：封顶查不清时回包多带 `reason`（`ISSUE_GATE_*`，如任务库忙 `ISSUE_GATE_STORE_BUSY`），
//! sidecar 据此区分文案并决定是否重试；`code` 仍是 `ISSUE_EXEC_CAP_DENIED`。

use super::super::{auth, SecurityState};
use crate::issues::exec_cap::{self, ExecCapDenied, ExecCategory, ExecOrigin};
use crate::issues::indirect_gate::{self, IndirectAction, IndirectDenied};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Deserialize)]
pub(crate) struct ExecGateRequest {
    #[serde(default)]
    thread_id: Option<String>,
    action: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct ExecGateResponse {
    allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

impl From<Result<(), IndirectDenied>> for ExecGateResponse {
    fn from(result: Result<(), IndirectDenied>) -> Self {
        match result {
            Ok(()) => Self {
                allowed: true,
                ..Default::default()
            },
            Err(denied) => Self {
                allowed: false,
                code: Some(denied.code),
                message: Some(denied.message),
                reason: None,
            },
        }
    }
}

/// 路由的可测部分：解析动作 + 判定。`action` 先按间接执行动作解析；认不出时再按
/// 执行封顶类别（[`ExecCategory`]，Q315）解析，只问封顶。间接执行动作同时也先过封顶。
pub(crate) async fn decide(
    user_root: PathBuf,
    request: ExecGateRequest,
) -> Result<ExecGateResponse, SecurityError> {
    let wire = request.action.trim();
    if IndirectAction::parse(wire).is_none() {
        if let Some(category) = ExecCategory::parse(wire) {
            return Ok(cap_guard(user_root, request.thread_id, category)
                .await
                .into());
        }
    }
    if let Some(category) = IndirectAction::parse(wire).map(cap_category) {
        let found = cap_guard(user_root.clone(), request.thread_id.clone(), category).await;
        if found.is_err() {
            return Ok(found.into());
        }
    }
    let action = IndirectAction::parse(request.action.trim()).ok_or_else(|| {
        SecurityError::Validation(format!("unknown exec-gate action: {}", request.action))
    })?;
    Ok(indirect_gate::guard(user_root, request.thread_id, action)
        .await
        .into())
}

/// 间接执行动作对应的封顶类别（批量判定 [`super::exec_gates`] 共用）。
pub(crate) fn cap_category(action: IndirectAction) -> ExecCategory {
    match action {
        IndirectAction::TaskGraph => ExecCategory::TaskGraph,
        IndirectAction::PluginWorker => ExecCategory::PluginWorker,
        IndirectAction::ScriptPath => ExecCategory::ScriptPath,
    }
}

async fn cap_guard(
    user_root: PathBuf,
    thread: Option<String>,
    category: ExecCategory,
) -> Result<(), ExecCapDenied> {
    exec_cap::guard(user_root, thread, ExecOrigin::Agent, category).await
}

impl From<Result<(), ExecCapDenied>> for ExecGateResponse {
    fn from(result: Result<(), ExecCapDenied>) -> Self {
        match result {
            Ok(()) => Self {
                allowed: true,
                ..Default::default()
            },
            Err(denied) => Self {
                allowed: false,
                code: Some(denied.code),
                message: Some(denied.message),
                reason: denied.reason,
            },
        }
    }
}

/// `POST /secure/issue/exec-gate`
pub(crate) async fn exec_gate(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ExecGateRequest>,
) -> Result<Json<ExecGateResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue exec-gate requires sidecar token".into(),
        ));
    }
    decide(state.user_root(), request).await.map(Json)
}

#[cfg(test)]
pub(crate) fn request(thread_id: Option<&str>, action: &str) -> ExecGateRequest {
    ExecGateRequest {
        thread_id: thread_id.map(str::to_owned),
        action: action.to_owned(),
    }
}

impl ExecGateResponse {
    pub(crate) fn allowed(&self) -> bool {
        self.allowed
    }
}

#[cfg(test)]
impl ExecGateResponse {
    pub(crate) fn code(&self) -> Option<&'static str> {
        self.code
    }

    pub(crate) fn message(&self) -> Option<&str> {
        self.message.as_deref()
    }

    pub(crate) fn reason(&self) -> Option<&'static str> {
        self.reason
    }
}
