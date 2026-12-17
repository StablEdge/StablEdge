//! Agent 写 docx 的高风险 op（`AGENT_APPROVAL_REQUIRED_DOCX_OPS`）逐次审批票据。
//!
//! 流程与安装票据同构（[`super::TicketStore`]）：sidecar 弹单次审批卡前调
//! `/secure/office/docx/approval` 登记（绑定审批对话、解析后的路径、整批 ChangeSet 摘要）→ 用户作答经
//! Tauri 命令 `agent_submit_tool_approval` 写入（[`record_answer`]）→ `/secure/office/docx/save`
//! 带 `{approval_id, thread_id}` 时一次性核销（[`DocxTicketStore::consume`]）。
//! sidecar 能登记票据，但不能替用户批准；批准只对用户看到的那一批、那一个文件有效，用一次即作废。

use super::{
    now_secs, scope_belongs_to, APPROVAL_ID_PARTS, APPROVAL_ID_SEPARATOR, TICKET_TTL_SECS,
};
use crate::office_worker::types::OfficeChangeSet;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// 审批编号的工具段：sidecar 统一 Office 工具名（`tool_protocol.OFFICE_TOOL`）。
pub const DOCX_APPROVAL_TOOL: &str = "office";

/// 拒绝原因（随 `OFFICE_OP_REQUIRES_APPROVAL` 的 message 回给模型 / 日志）。
pub mod reasons {
    pub const INVALID: &str = "approval_invalid";
    pub const SCOPE_MISMATCH: &str = "approval_scope_mismatch";
    pub const DUPLICATE: &str = "approval_duplicate";
    pub const MISSING: &str = "approval_missing";
    pub const PENDING: &str = "approval_pending";
    pub const DENIED: &str = "approval_denied";
    pub const REPLAYED: &str = "approval_replayed";
    pub const EXPIRED: &str = "approval_expired";
    pub const THREAD_MISMATCH: &str = "approval_thread_mismatch";
    pub const PATH_MISMATCH: &str = "approval_path_mismatch";
    pub const CHANGE_SET_MISMATCH: &str = "approval_change_set_mismatch";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DocxTicketState {
    Pending,
    Approved,
    Denied,
    /// 已核销（含核对失败作废、sidecar 拒收作答）；保留到过期，重放时报 REPLAYED。
    Consumed,
}

/// 票据绑定的内容：审批对话、宿主解析后的绝对路径、规范化 ChangeSet 的 SHA-256。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocxTicketBinding {
    pub thread_id: String,
    pub path: String,
    pub change_set_sha256: String,
}

#[derive(Debug, Clone)]
struct DocxTicket {
    binding: DocxTicketBinding,
    state: DocxTicketState,
    expires_at: i64,
}

#[derive(Default)]
pub struct DocxTicketStore {
    tickets: Mutex<HashMap<String, DocxTicket>>,
}

static GLOBAL: LazyLock<DocxTicketStore> = LazyLock::new(DocxTicketStore::default);

/// 进程内唯一的 docx 票据表：网关登记 / 核销，Tauri 审批命令作答。
pub fn docx_tickets() -> &'static DocxTicketStore {
    &GLOBAL
}

/// ChangeSet 摘要：按宿主类型重新序列化后取 SHA-256，登记与保存两次反序列化的同一批 op 必然同值。
pub fn change_set_digest(change_set: &OfficeChangeSet) -> String {
    let bytes = serde_json::to_vec(change_set).unwrap_or_default();
    format!("{:x}", Sha256::digest(bytes))
}

/// 审批编号 `{作用域}:office:{调用}` 的格式与作用域归属（作用域是审批对话或其子代理作用域）。
pub fn validate_approval_id(approval_id: &str, thread_id: &str) -> Result<(), &'static str> {
    let parts: Vec<&str> = approval_id
        .rsplitn(APPROVAL_ID_PARTS, APPROVAL_ID_SEPARATOR)
        .collect();
    let scope = match parts.as_slice() {
        [call, tool, scope]
            if !scope.is_empty() && *tool == DOCX_APPROVAL_TOOL && !call.is_empty() =>
        {
            *scope
        }
        _ => return Err(reasons::INVALID),
    };
    if thread_id.trim().is_empty() || !scope_belongs_to(scope, thread_id) {
        return Err(reasons::SCOPE_MISMATCH);
    }
    Ok(())
}

impl DocxTicketStore {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, DocxTicket>> {
        self.tickets.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn register(
        &self,
        approval_id: &str,
        binding: DocxTicketBinding,
        now: i64,
    ) -> Result<(), &'static str> {
        validate_approval_id(approval_id, &binding.thread_id)?;
        let mut map = self.lock();
        map.retain(|_, ticket| ticket.expires_at >= now);
        if map.contains_key(approval_id) {
            return Err(reasons::DUPLICATE);
        }
        map.insert(
            approval_id.to_owned(),
            DocxTicket {
                binding,
                state: DocxTicketState::Pending,
                expires_at: now.saturating_add(TICKET_TTL_SECS),
            },
        );
        Ok(())
    }

    /// 用户作答（只由 Tauri 命令调用）。只有待答的票据能作答一次。
    pub fn resolve(&self, approval_id: &str, approved: bool, now: i64) -> Result<(), &'static str> {
        let mut map = self.lock();
        map.retain(|_, ticket| ticket.expires_at >= now);
        let ticket = map.get_mut(approval_id).ok_or(reasons::MISSING)?;
        if ticket.state != DocxTicketState::Pending {
            return Err(reasons::REPLAYED);
        }
        ticket.state = if approved {
            DocxTicketState::Approved
        } else {
            DocxTicketState::Denied
        };
        Ok(())
    }

    /// 保存前一次性核销：用户已批准，且对话、路径、ChangeSet 摘要都与登记时一致。
    pub fn consume(
        &self,
        approval_id: &str,
        binding: &DocxTicketBinding,
        now: i64,
    ) -> Result<(), &'static str> {
        let mut map = self.lock();
        let ticket = map.get_mut(approval_id).ok_or(reasons::MISSING)?;
        if ticket.expires_at < now {
            map.remove(approval_id);
            return Err(reasons::EXPIRED);
        }
        match ticket.state {
            DocxTicketState::Pending => return Err(reasons::PENDING),
            DocxTicketState::Denied => return Err(reasons::DENIED),
            DocxTicketState::Consumed => return Err(reasons::REPLAYED),
            DocxTicketState::Approved => {}
        }
        // 核对失败也作废：批准只对用户看到的那一份内容有效，不留给改过参数的重试。
        ticket.state = DocxTicketState::Consumed;
        let bound = &ticket.binding;
        if bound.thread_id != binding.thread_id {
            return Err(reasons::THREAD_MISMATCH);
        }
        if bound.path != binding.path {
            return Err(reasons::PATH_MISMATCH);
        }
        if bound.change_set_sha256 != binding.change_set_sha256 {
            return Err(reasons::CHANGE_SET_MISMATCH);
        }
        Ok(())
    }

    /// sidecar 没收下这次作答（卡片已不在等待）时作废，免得批准悬空留到过期。
    pub fn revoke(&self, approval_id: &str) {
        if let Some(ticket) = self.lock().get_mut(approval_id) {
            ticket.state = DocxTicketState::Consumed;
        }
    }

    /// 切账号 teardown 时清空。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn clear(&self) {
        self.lock().clear();
    }
}

/// Tauri 审批命令写入作答；返回是否命中了一张 docx 票据（用于 sidecar 拒收时作废）。
/// 不按 `tool_name` 过滤：票据只能由登记写入，编号查不到就是别的卡片。
pub fn record_answer(approval_id: &str, approved: bool) -> bool {
    match docx_tickets().resolve(approval_id, approved, now_secs()) {
        Ok(()) => true,
        Err(reason) if reason == reasons::MISSING => false,
        Err(reason) => {
            tracing::warn!(reason, "docx approval answer not recorded");
            false
        }
    }
}

#[cfg(test)]
#[path = "office_docx_tests.rs"]
mod tests;
