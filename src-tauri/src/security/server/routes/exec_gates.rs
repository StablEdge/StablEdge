//! `/secure/issue/exec-gates` — sidecar 拼工具列表时一次问齐（Q-49 Q2-D）。
//!
//! 请求 `{thread_id?, actions: [..]}`，每个 `action` 取值与 `/secure/issue/exec-gate`
//! （[`super::issue_exec_gate`]）相同：先按间接执行动作解析，认不出再按执行封顶类别解析。
//! 回包 `{results: {action: {allowed, code?, message?, reason?}}}`，每一项与逐条判定的回包逐字相同
//! （`issues/tests/gate_batch_tests.rs` 比对）；区别只在宿主只开一次任务库、只拿一次读锁
//! （[`crate::issues::gate_batch`]）。`actions` 为空、超过 [`EXEC_GATES_MAX_ACTIONS`]、有重复或认不出
//! 时整批按参数错误（400）拒绝。sidecar 拿不到 200 或回包缺项，一律整批按拒绝处理。

use super::super::{auth, SecurityState};
use super::issue_exec_gate::{cap_category, ExecGateResponse};
use crate::issues::exec_cap::{self, ExecCategory};
use crate::issues::gate_batch::{self, Snapshot};
use crate::issues::indirect_gate::{self, IndirectAction};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// 一次最多问几项：间接执行动作（3）+ 封顶类别（15）的全集也只有 18 项，留出余量又挡住滥用。
pub const EXEC_GATES_MAX_ACTIONS: usize = 32;

#[derive(Debug, Deserialize)]
pub(crate) struct ExecGatesRequest {
    #[serde(default)]
    thread_id: Option<String>,
    actions: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct ExecGatesResponse {
    results: BTreeMap<String, ExecGateResponse>,
}

/// 一项要问的判定：与逐条路由同一个解析顺序。
#[derive(Debug, Clone, Copy)]
enum Gate {
    Indirect(IndirectAction),
    Cap(ExecCategory),
}

fn parse(wire: &str) -> Option<Gate> {
    IndirectAction::parse(wire)
        .map(Gate::Indirect)
        .or_else(|| ExecCategory::parse(wire).map(Gate::Cap))
}

fn parse_all(actions: &[String]) -> Result<Vec<(String, Gate)>, SecurityError> {
    if actions.is_empty() || actions.len() > EXEC_GATES_MAX_ACTIONS {
        return Err(SecurityError::Validation(format!(
            "exec-gates actions must be 1..={EXEC_GATES_MAX_ACTIONS}, got {}",
            actions.len()
        )));
    }
    let mut parsed: Vec<(String, Gate)> = Vec::with_capacity(actions.len());
    for raw in actions {
        let wire = raw.trim();
        let gate = parse(wire).ok_or_else(|| {
            SecurityError::Validation(format!("unknown exec-gates action: {raw}"))
        })?;
        if parsed.iter().any(|(seen, _)| seen == wire) {
            return Err(SecurityError::Validation(format!(
                "duplicate exec-gates action: {wire}"
            )));
        }
        parsed.push((wire.to_owned(), gate));
    }
    Ok(parsed)
}

fn cap_verdict(snapshot: &Snapshot, category: ExecCategory) -> ExecGateResponse {
    match &snapshot.cap {
        Ok(found) => exec_cap::verdict(found, category).into(),
        Err(fault) => Err::<(), _>(exec_cap::unclear_denied(category, fault)).into(),
    }
}

fn verdict(snapshot: &Snapshot, gate: Gate) -> ExecGateResponse {
    match gate {
        Gate::Cap(category) => cap_verdict(snapshot, category),
        Gate::Indirect(action) => {
            let capped = cap_verdict(snapshot, cap_category(action));
            if !capped.allowed() {
                return capped;
            }
            indirect_gate::verdict(snapshot.indirect.clone(), action).into()
        }
    }
}

/// 路由的可测部分：解析全部动作 → 一个快照 → 逐项判定。
pub(crate) async fn decide_batch(
    user_root: PathBuf,
    request: ExecGatesRequest,
) -> Result<ExecGatesResponse, SecurityError> {
    let gates = parse_all(&request.actions)?;
    let thread = request.thread_id;
    let snapshot = tokio::task::spawn_blocking(move || {
        gate_batch::judge_blocking(&user_root, thread.as_deref())
    })
    .await
    .map_err(|e| SecurityError::SandboxExecution(format!("exec-gates 判定中断（{e}）")))?;
    let results = gates
        .into_iter()
        .map(|(wire, gate)| (wire, verdict(&snapshot, gate)))
        .collect();
    Ok(ExecGatesResponse { results })
}

/// `POST /secure/issue/exec-gates`
pub(crate) async fn batch(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ExecGatesRequest>,
) -> Result<Json<ExecGatesResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue exec-gates requires sidecar token".into(),
        ));
    }
    decide_batch(state.user_root(), request).await.map(Json)
}

#[cfg(test)]
pub(crate) fn batch_request(thread_id: Option<&str>, actions: &[&str]) -> ExecGatesRequest {
    ExecGatesRequest {
        thread_id: thread_id.map(str::to_owned),
        actions: actions.iter().map(|a| (*a).to_owned()).collect(),
    }
}

#[cfg(test)]
impl ExecGatesResponse {
    pub(crate) fn get(&self, action: &str) -> Option<&ExecGateResponse> {
        self.results.get(action)
    }

    pub(crate) fn len(&self) -> usize {
        self.results.len()
    }
}
