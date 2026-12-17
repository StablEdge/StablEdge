//! `/secure/office/docx/approval`：sidecar 弹 docx 高风险 op 的单次审批卡前登记一次性票据。
//!
//! 只在内存票据表（`approval_ticket::office_docx`）登记一张待作答票据，不读写文件；
//! 作答只能由用户经 Tauri 命令 `agent_submit_tool_approval` 写入，保存时由 `office::docx_save` 核销。

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use super::office_agent_policy::agent_docx_ops_requiring_approval;
use crate::office_worker::types::OfficeChangeSet;
use crate::security::approval_ticket::now_secs;
use crate::security::approval_ticket::office_docx::{
    change_set_digest, docx_tickets, validate_approval_id, DocxTicketBinding, DocxTicketStore,
};
use crate::security::error::SecurityError;
use axum::{extract::State, routing::post, Json, Router};
use serde::{Deserialize, Serialize};

/// 与 `python/app/office_docx/constants.py::ROUTE_DOCX_APPROVAL` 一致。
pub(crate) const ROUTE_DOCX_APPROVAL: &str = "/secure/office/docx/approval";

const NOTHING_TO_APPROVE: &str =
    "this change set has no op that needs per-use approval; save it directly";

/// 由 `build_router` 并入总路由，鉴权中间件照旧作用于它。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new().route(ROUTE_DOCX_APPROVAL, post(register))
}

/// 登记请求：`approval_thread_id` 是审批对话（子代理时为父对话），`thread_id` 是解析路径用的对话。
#[derive(Debug, Deserialize)]
pub(crate) struct DocxApprovalRegisterRequest {
    pub approval_id: String,
    pub approval_thread_id: String,
    pub path: String,
    #[serde(default)]
    pub thread_id: Option<String>,
    pub change_set: OfficeChangeSet,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(crate) struct DocxApprovalRegistered {
    pub registered: bool,
}

fn rejected(reason: &str) -> SecurityError {
    SecurityError::Validation(format!("docx approval not registered: {reason}"))
}

/// 登记主体（路径已由宿主解析；可注入票据表 / 时钟）。
pub(crate) fn register_with(
    request: &DocxApprovalRegisterRequest,
    resolved_path: String,
    store: &DocxTicketStore,
    now: i64,
) -> Result<DocxApprovalRegistered, SecurityError> {
    let binding = DocxTicketBinding {
        thread_id: request.approval_thread_id.clone(),
        path: resolved_path,
        change_set_sha256: change_set_digest(&request.change_set),
    };
    store
        .register(&request.approval_id, binding, now)
        .map(|()| DocxApprovalRegistered { registered: true })
        .map_err(rejected)
}

async fn register(
    State(state): State<SecurityState>,
    Json(request): Json<DocxApprovalRegisterRequest>,
) -> Result<Json<DocxApprovalRegistered>, SecurityError> {
    if agent_docx_ops_requiring_approval(&request.change_set).is_empty() {
        return Err(rejected(NOTHING_TO_APPROVE));
    }
    validate_approval_id(&request.approval_id, &request.approval_thread_id).map_err(rejected)?;
    let resolved =
        resolve_path_with_thread(&state, &request.path, request.thread_id.as_deref()).await?;
    register_with(&request, resolved, docx_tickets(), now_secs()).map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(approval_id: &str) -> DocxApprovalRegisterRequest {
        serde_json::from_value(json!({
            "approval_id": approval_id,
            "approval_thread_id": "thread-a",
            "path": "report.docx",
            "change_set": {"doc_kind": "docx", "ops": [{"kind": "docx_accept_all_revisions"}]},
        }))
        .expect("request parses")
    }

    #[test]
    fn registers_a_pending_ticket_bound_to_the_resolved_path() {
        let store = DocxTicketStore::default();
        let req = request("thread-a:office:call-1");
        let resolved = "C:/work/report.docx".to_owned();
        assert_eq!(
            register_with(&req, resolved.clone(), &store, 10).unwrap(),
            DocxApprovalRegistered { registered: true }
        );
        let binding = DocxTicketBinding {
            thread_id: "thread-a".to_owned(),
            path: resolved,
            change_set_sha256: change_set_digest(&req.change_set),
        };
        // 登记只得到待答票据：sidecar 自己不能把它变成已批准。
        assert_eq!(
            store.consume(&req.approval_id, &binding, 11),
            Err(crate::security::approval_ticket::office_docx::reasons::PENDING)
        );
        assert!(register_with(&req, "C:/x.docx".to_owned(), &store, 12).is_err());
    }

    #[test]
    fn foreign_scope_is_refused() {
        let store = DocxTicketStore::default();
        let req = request("thread-b:office:call-1");
        assert!(register_with(&req, "C:/work/report.docx".to_owned(), &store, 10).is_err());
    }
}
