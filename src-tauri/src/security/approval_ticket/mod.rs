//! Agent 发起安装的宿主审批记录（一次性票据）与集中判定。
//!
//! 流程：sidecar 弹确认卡前调 `/secure/skills/install/approval` 登记票据（绑定对话、预览令牌、
//! 候选）→ 用户在卡上作答，Tauri 命令 `agent_submit_tool_approval` 调 [`TicketStore::resolve`]
//! → 提交时若 [`decide::decide`] 判定需要审批，路由调 [`TicketStore::consume`] 一次性核销。
//! 作答只能经 Tauri 命令写入，sidecar 无法替用户批准。

pub mod codes;
pub mod decide;
pub mod gate;
pub mod office_docx;
pub mod turns;

use decide::InstallKind;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// 与 `skill_install::PREVIEW_TTL` 同长：票据不会比它绑定的预览活得更久。
pub const TICKET_TTL_SECS: i64 = 10 * 60;
/// 审批编号 `{作用域}:{工具}:{调用}` 的段数（从右切：子代理作用域自己带冒号）。
const APPROVAL_ID_PARTS: usize = 3;
const APPROVAL_ID_SEPARATOR: char = ':';
/// 子代理对话作用域 `subagent-{父对话}:{kind}:{worker}…`（sidecar `SUBAGENT_THREAD_PREFIX` +
/// `child_conversation_id`）；嵌套子代理仍以最外层父对话开头。
const SUBAGENT_SCOPE_PREFIX: &str = "subagent-";

/// 用户审批时看到的安装内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TicketBinding {
    Candidate {
        id: String,
        hash: String,
    },
    /// 已排序去重的候选 id 集合。
    Batch {
        ids: Vec<String>,
    },
}

impl TicketBinding {
    pub fn batch(ids: &[String]) -> Self {
        let mut ids = ids.to_vec();
        ids.sort();
        ids.dedup();
        Self::Batch { ids }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TicketState {
    Pending,
    Approved,
    Denied,
    /// 已核销（含核对失败作废）；保留到过期，重放时报 REPLAYED。
    Consumed,
}

#[derive(Debug, Clone)]
struct Ticket {
    kind: InstallKind,
    scope: String,
    thread_id: String,
    preview_token: String,
    binding: TicketBinding,
    state: TicketState,
    expires_at: i64,
}

/// 用户作答后返回给 hitl 的票据身份（用于记「本轮始终允许」）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedTicket {
    pub kind: InstallKind,
    pub scope: String,
    pub thread_id: String,
}

/// 登记请求（预览存在、候选与哈希匹配由调用方先向安装服务核对）。
pub struct TicketRequest<'a> {
    pub kind: InstallKind,
    pub approval_id: &'a str,
    pub thread_id: &'a str,
    pub preview_token: &'a str,
    pub binding: TicketBinding,
}

#[derive(Default)]
pub struct TicketStore {
    tickets: Mutex<HashMap<String, Ticket>>,
}

static GLOBAL: LazyLock<TicketStore> = LazyLock::new(TicketStore::default);

/// 进程内唯一的票据表：网关路由登记 / 核销，Tauri 审批命令作答。
pub fn tickets() -> &'static TicketStore {
    &GLOBAL
}

/// 切账号 teardown：票据（含 docx 审批票据）和本轮状态都属于旧账号，一并清空。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn clear_all() {
    tickets().clear();
    office_docx::docx_tickets().clear();
    turns::global().clear();
}

/// 票据与预览共用的秒级时间戳。
pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}

/// 审批编号的作用域段；工具段必须与安装类型一致。
pub fn approval_scope(approval_id: &str, kind: InstallKind) -> Result<String, &'static str> {
    let parts: Vec<&str> = approval_id
        .rsplitn(APPROVAL_ID_PARTS, APPROVAL_ID_SEPARATOR)
        .collect();
    match parts.as_slice() {
        [call, tool, scope]
            if !scope.is_empty() && *tool == kind.tool_name() && !call.is_empty() =>
        {
            Ok((*scope).to_owned())
        }
        _ => Err(codes::SKILL_INSTALL_APPROVAL_INVALID),
    }
}

/// 审批作用域是否属于这个对话：就是它，或是它的子代理作用域。
pub fn scope_belongs_to(scope: &str, thread_id: &str) -> bool {
    scope == thread_id
        || scope
            .strip_prefix(SUBAGENT_SCOPE_PREFIX)
            .and_then(|rest| rest.strip_prefix(thread_id))
            .is_some_and(|rest| rest.starts_with(APPROVAL_ID_SEPARATOR))
}

/// 登记请求的参数校验（路由在查预览前先调）：三项必填、编号格式、作用域归属。
/// 返回审批作用域。
pub fn validate_registration(
    kind: InstallKind,
    approval_id: &str,
    thread_id: &str,
    preview_token: &str,
) -> Result<String, &'static str> {
    if [approval_id, thread_id, preview_token]
        .iter()
        .any(|field| field.trim().is_empty())
    {
        return Err(codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED);
    }
    let scope = approval_scope(approval_id, kind)?;
    if !scope_belongs_to(&scope, thread_id) {
        return Err(codes::SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH);
    }
    Ok(scope)
}

impl TicketStore {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Ticket>> {
        self.tickets.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn prune(map: &mut HashMap<String, Ticket>, now: i64) {
        map.retain(|_, ticket| ticket.expires_at >= now);
    }

    pub fn register(&self, request: TicketRequest<'_>, now: i64) -> Result<(), &'static str> {
        let scope = validate_registration(
            request.kind,
            request.approval_id,
            request.thread_id,
            request.preview_token,
        )?;
        let mut map = self.lock();
        Self::prune(&mut map, now);
        if map.contains_key(request.approval_id) {
            return Err(codes::SKILL_INSTALL_APPROVAL_DUPLICATE);
        }
        map.insert(
            request.approval_id.to_owned(),
            Ticket {
                kind: request.kind,
                scope,
                thread_id: request.thread_id.to_owned(),
                preview_token: request.preview_token.to_owned(),
                binding: request.binding,
                state: TicketState::Pending,
                expires_at: now.saturating_add(TICKET_TTL_SECS),
            },
        );
        Ok(())
    }

    /// 用户作答（只由 Tauri 命令调用）。只有待答的票据能作答一次。
    pub fn resolve(
        &self,
        approval_id: &str,
        approved: bool,
        now: i64,
    ) -> Result<ResolvedTicket, &'static str> {
        let mut map = self.lock();
        Self::prune(&mut map, now);
        let ticket = map
            .get_mut(approval_id)
            .ok_or(codes::SKILL_INSTALL_APPROVAL_MISSING)?;
        if ticket.state != TicketState::Pending {
            return Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED);
        }
        ticket.state = if approved {
            TicketState::Approved
        } else {
            TicketState::Denied
        };
        Ok(ResolvedTicket {
            kind: ticket.kind,
            scope: ticket.scope.clone(),
            thread_id: ticket.thread_id.clone(),
        })
    }

    /// 提交前一次性核销：对话、令牌、候选都要与登记时一致，且用户已批准。
    pub fn consume(&self, request: &TicketRequest<'_>, now: i64) -> Result<(), &'static str> {
        let mut map = self.lock();
        let ticket = map
            .get_mut(request.approval_id)
            .ok_or(codes::SKILL_INSTALL_APPROVAL_MISSING)?;
        if ticket.expires_at < now {
            map.remove(request.approval_id);
            return Err(codes::SKILL_INSTALL_APPROVAL_EXPIRED);
        }
        match ticket.state {
            TicketState::Pending => return Err(codes::SKILL_INSTALL_APPROVAL_PENDING),
            TicketState::Denied => return Err(codes::SKILL_INSTALL_APPROVAL_DENIED),
            TicketState::Consumed => return Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED),
            TicketState::Approved => {}
        }
        // 核对失败也作废：批准只对用户看到的那一份内容有效，不留给改过参数的重试。
        ticket.state = TicketState::Consumed;
        if ticket.kind != request.kind || ticket.thread_id != request.thread_id {
            return Err(codes::SKILL_INSTALL_APPROVAL_THREAD_MISMATCH);
        }
        if ticket.preview_token != request.preview_token {
            return Err(codes::SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH);
        }
        if ticket.binding != request.binding {
            return Err(codes::SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH);
        }
        Ok(())
    }

    /// sidecar 没收下这次作答（卡片已不在等待）时作废，免得批准悬空留到过期。
    pub fn revoke(&self, approval_id: &str) {
        if let Some(ticket) = self.lock().get_mut(approval_id) {
            ticket.state = TicketState::Consumed;
        }
    }

    /// 切账号 teardown 时清空。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn clear(&self) {
        self.lock().clear();
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod store_tests;

#[cfg(test)]
#[path = "decide_kind_tests.rs"]
mod decide_kind_tests;
