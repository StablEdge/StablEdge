//! Agent 写 docx 的 op 准入：只在 Agent 入口 `/secure/office/docx/save`（`office::docx_save`）调用。
//!
//! 用户 Q-44：Agent 做「全部接受 / 全部拒绝修订、删除批注」每次都要用户单独审批（第 5 期接入）：
//! - 不带审批身份：混有这几类 op 就整批拒绝（不写盘，返回 `OFFICE_OP_REQUIRES_APPROVAL`）；
//! - 带 `approval{approval_id, thread_id}`：必须命中用户经 Tauri 命令批准过、与本次对话 / 路径 / ChangeSet 摘要
//!   一致的一次性票据（`approval_ticket::office_docx`），核销后才写盘。
//!
//! 另有只给用户编辑器用的 op（`USER_EDITOR_ONLY_DOCX_OPS`，如跨段替换 `docx_replace_range`）：Agent 入口一律拒绝，
//! 带不带审批都不放行（`OFFICE_OP_UNSUPPORTED`）。
//!
//! 用户在编辑器经 `office_save_docx` 命令保存不经过这里，不受影响；其余 op（含 `tracked` 修订模式改文字）照常放行。

use crate::commands::error::SerializableError;
use crate::office_worker::docx::OfficeSaveDocxRequest;
use crate::office_worker::types::{OfficeChangeSet, OfficeOp};
use crate::office_worker::worker_codes::{OFFICE_OP_REQUIRES_APPROVAL, OFFICE_OP_UNSUPPORTED};
use crate::security::approval_ticket::office_docx::{
    change_set_digest, DocxTicketBinding, DocxTicketStore,
};
use serde::Deserialize;

/// Agent 每次执行都要用户单独审批的 docx op（`OfficeOp` 的 `kind` 值）。唯一名单：sidecar
/// `office_docx/constants.py::DOCX_APPROVAL_REQUIRED_OPS` 只是镜像（`test_docx_review_parity.py` 断言一致）。
pub(crate) const AGENT_APPROVAL_REQUIRED_DOCX_OPS: &[&str] = &[
    "docx_accept_all_revisions",
    "docx_reject_all_revisions",
    "docx_delete_comment",
];

/// 只给用户编辑器用的 docx op：Agent 工具不暴露，Agent 入口收到就整批拒绝（审批票据也不放行）。
pub(crate) const USER_EDITOR_ONLY_DOCX_OPS: &[&str] = &["docx_replace_range"];

/// Agent 不能直接执行、要用户单独审批的 pptx op。pptx 还没有审批票据，混有这些 op 就整批拒绝；
/// 工具说明（`python/app/tools/office_pptx_tool.py`）写明了这条限制。
pub(crate) const AGENT_APPROVAL_REQUIRED_PPTX_OPS: &[&str] = &["pptx_delete_comment"];

/// op 的 `kind` 标签（与发给 worker 的 JSON 同一口径）。
fn op_kind(op: &OfficeOp) -> Option<String> {
    let value = serde_json::to_value(op).ok()?;
    value.get("kind")?.as_str().map(str::to_owned)
}

fn ops_requiring_approval(change_set: &OfficeChangeSet, listed: &[&str]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for kind in change_set.ops.iter().filter_map(op_kind) {
        if listed.contains(&kind.as_str()) && !found.contains(&kind) {
            found.push(kind);
        }
    }
    found
}

/// 这批 op 里需要审批的 `kind`（去重、按首次出现排序）。
pub(crate) fn agent_docx_ops_requiring_approval(change_set: &OfficeChangeSet) -> Vec<String> {
    ops_requiring_approval(change_set, AGENT_APPROVAL_REQUIRED_DOCX_OPS)
}

/// Agent 入口的准入判定：混有任何一个需审批的 op 就整批拒绝。
pub(crate) fn check_agent_docx_change_set(
    change_set: &OfficeChangeSet,
) -> Result<(), SerializableError> {
    reject_blocked(agent_docx_ops_requiring_approval(change_set))
}

/// Agent 入口拒绝编辑器专用 op：混有一个就整批拒绝，不读写文件。
pub(crate) fn check_agent_docx_editor_only(
    change_set: &OfficeChangeSet,
) -> Result<(), SerializableError> {
    let blocked = ops_requiring_approval(change_set, USER_EDITOR_ONLY_DOCX_OPS);
    if blocked.is_empty() {
        return Ok(());
    }
    Err(SerializableError::new(
        OFFICE_OP_UNSUPPORTED,
        format!(
            "{} is only available in the document editor; the agent cannot use it. \
             Nothing was written.",
            blocked.join(", ")
        ),
    ))
}

/// Agent 写 pptx 的准入：混有 `AGENT_APPROVAL_REQUIRED_PPTX_OPS` 就整批拒绝（不写盘）。
/// 用户在编辑器经 `office_save_pptx` 命令删批注不经过这里。
pub(crate) fn check_agent_pptx_change_set(
    change_set: &OfficeChangeSet,
) -> Result<(), SerializableError> {
    reject_blocked(ops_requiring_approval(
        change_set,
        AGENT_APPROVAL_REQUIRED_PPTX_OPS,
    ))
}

fn reject_blocked(blocked: Vec<String>) -> Result<(), SerializableError> {
    if blocked.is_empty() {
        return Ok(());
    }
    Err(SerializableError::new(
        OFFICE_OP_REQUIRES_APPROVAL,
        format!(
            "{} requires the user's approval for each use; the agent cannot apply it directly. \
             Nothing was written.",
            blocked.join(", ")
        ),
    ))
}

/// sidecar 保存时带来的审批身份：只用来定位宿主票据，是否已批准由票据状态决定。
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct DocxApprovalClaim {
    pub approval_id: String,
    pub thread_id: String,
}

/// Agent 入口的保存请求：字段与 `OfficeSaveDocxRequest` 相同，另带可选的审批身份。
/// 不在 `OfficeSaveDocxRequest` 上加字段：它是前端命令的 specta 类型，用户保存不该看到审批参数。
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct AgentDocxSaveRequest {
    pub path: String,
    #[serde(default)]
    pub data_url: Option<String>,
    pub change_set: OfficeChangeSet,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub action_name: Option<String>,
    #[serde(default)]
    pub approval: Option<DocxApprovalClaim>,
}

impl AgentDocxSaveRequest {
    pub(crate) fn into_parts(self) -> (OfficeSaveDocxRequest, Option<DocxApprovalClaim>) {
        let request = OfficeSaveDocxRequest {
            path: self.path,
            data_url: self.data_url,
            change_set: self.change_set,
            thread_id: self.thread_id,
            action_name: self.action_name,
        };
        (request, self.approval)
    }
}

fn approval_error(blocked: &[String], reason: &str) -> SerializableError {
    SerializableError::new(
        OFFICE_OP_REQUIRES_APPROVAL,
        format!(
            "{} was not approved by the user for this exact batch (reason={reason}). \
             Nothing was written; request approval again.",
            blocked.join(", ")
        ),
    )
}

/// 高风险 op 的放行：没有就直接通过；有则必须带审批身份并一次性核销票据。
/// `resolved_path` 是宿主解析后的路径（与登记时同一口径）。不带身份时按旧口径整批拒绝。
pub(crate) fn authorize_approved_docx_ops(
    change_set: &OfficeChangeSet,
    approval: Option<&DocxApprovalClaim>,
    resolved_path: &str,
    store: &DocxTicketStore,
    now: i64,
) -> Result<(), SerializableError> {
    let blocked = agent_docx_ops_requiring_approval(change_set);
    if blocked.is_empty() {
        return Ok(());
    }
    let Some(claim) = approval else {
        return check_agent_docx_change_set(change_set);
    };
    let binding = DocxTicketBinding {
        thread_id: claim.thread_id.clone(),
        path: resolved_path.to_owned(),
        change_set_sha256: change_set_digest(change_set),
    };
    store
        .consume(&claim.approval_id, &binding, now)
        .map_err(|reason| approval_error(&blocked, reason))
}

#[cfg(test)]
#[path = "office_agent_policy_tests.rs"]
mod tests;
