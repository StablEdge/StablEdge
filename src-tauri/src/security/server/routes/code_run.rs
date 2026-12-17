//! `/secure/code/run` — sidecar 的 `/api/v1/code/run` 转发到这里，由宿主执行代码节点
//! （[`crate::security::code_run`]，Q315 方案 A）。
//!
//! 这是 Agent 来源：先过外部任务执行封顶（[`crate::issues::exec_cap`]，类别 `code_run`）；
//! 缺 thread 且本机有已派出的外部任务时拒绝（fail-closed）。前端代码节点不走这里，走宿主命令
//! `code_node_run`（本人来源）。
//!
//! 业务结果一律 200：`{ok: true, output}` 或 `{ok: false, code, message}`；鉴权失败走 HTTP 错误。

use super::super::SecurityState;
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
use crate::security::code_run;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
pub(crate) struct CodeRunRequest {
    #[serde(default = "default_language")]
    language: String,
    code: String,
    #[serde(default)]
    input: Value,
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    gate_thread_id: Option<String>,
}

fn default_language() -> String {
    code_run::LANGUAGE_PYTHON.to_owned()
}

#[derive(Debug, Serialize, PartialEq)]
pub(crate) struct CodeRunResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

impl CodeRunResponse {
    fn failed(code: &'static str, message: String) -> Self {
        Self {
            ok: false,
            output: None,
            code: Some(code),
            message: Some(message),
        }
    }
}

/// 路由的可测部分：封顶判定 + 执行。
pub(crate) async fn decide(user_root: std::path::PathBuf, req: CodeRunRequest) -> CodeRunResponse {
    let thread = crate::issues::binding::thread_of(req.gate_thread_id.clone())
        .or_else(|| req.thread_id.clone());
    let category = ExecCategory::CodeRun;
    if let Err(denied) = exec_cap::guard(user_root, thread, ExecOrigin::Agent, category).await {
        return CodeRunResponse::failed(denied.code, denied.message);
    }
    let allowed = code_run::LANGUAGES_GATEWAY;
    match code_run::run(&req.language, &req.code, req.input, allowed).await {
        Ok(output) => CodeRunResponse {
            ok: true,
            output: Some(output),
            code: None,
            message: None,
        },
        Err(error) => CodeRunResponse::failed(error.code, error.message),
    }
}

/// `POST /secure/code/run`（token 由主 Router 的中间件统一校验）。
pub(crate) async fn code_run(
    State(state): State<SecurityState>,
    Json(req): Json<CodeRunRequest>,
) -> Json<CodeRunResponse> {
    Json(decide(state.user_root(), req).await)
}
