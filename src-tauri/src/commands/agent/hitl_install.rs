//! 安装类确认卡、docx 高风险 op 单次审批卡的作答写入宿主票据（`security::approval_ticket`）。
//!
//! 作答只能经 Tauri 命令 `agent_submit_tool_approval` 写入：sidecar 能登记票据，但不能替用户批准。

use crate::security::approval_ticket::{self, decide::InstallKind, office_docx, turns};

/// 已接入宿主审批核验的安装工具。
const INSTALL_KINDS: [InstallKind; 3] = [InstallKind::Skill, InstallKind::Cli, InstallKind::Mcp];

fn install_kind(tool_name: &str) -> Option<InstallKind> {
    INSTALL_KINDS
        .into_iter()
        .find(|kind| kind.tool_name() == tool_name)
}

/// 写入作答；`session_wide && approved` 时把「本轮始终允许」记到该对话当前这一轮。
/// 返回是否命中了一张票据（用于 sidecar 拒收时作废）。
pub(super) fn record_answer(
    tool_name: &str,
    approval_id: &str,
    approved: bool,
    session_wide: bool,
) -> bool {
    // docx 单次审批卡不走「本轮始终允许」：只按编号写入，`session_wide` 不起作用。
    if office_docx::record_answer(approval_id, approved) {
        return true;
    }
    let Some(kind) = install_kind(tool_name) else {
        return false;
    };
    let now = approval_ticket::now_secs();
    match approval_ticket::tickets().resolve(approval_id, approved, now) {
        Ok(ticket) => {
            if approved && session_wide {
                let marked = turns::global().mark_always_allow(
                    &ticket.thread_id,
                    &ticket.scope,
                    ticket.kind.tool_name(),
                );
                tracing::info!(
                    code = "INSTALL_APPROVAL_ALWAYS_ALLOW_TURN",
                    kind = kind.tool_name(),
                    marked,
                    "install always-allow recorded for current turn"
                );
            }
            true
        }
        Err(code) => {
            // 没有票据（sidecar 未登记、已过期）时照常转发给 sidecar；提交阶段会因缺票据被拒。
            tracing::warn!(
                code,
                kind = kind.tool_name(),
                "install approval answer not recorded"
            );
            false
        }
    }
}

pub(super) fn revoke(approval_id: &str) {
    approval_ticket::tickets().revoke(approval_id);
    office_docx::docx_tickets().revoke(approval_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Q359：cli / mcp 安装卡的作答也写入宿主票据；wire 值与 sidecar 工具名一致。
    #[test]
    fn install_kind_covers_skill_cli_and_mcp() {
        assert_eq!(install_kind("skill_install"), Some(InstallKind::Skill));
        assert_eq!(install_kind("cli_install"), Some(InstallKind::Cli));
        assert_eq!(install_kind("mcp_install"), Some(InstallKind::Mcp));
        assert_eq!(install_kind("shell"), None);
        assert_eq!(install_kind(""), None);
    }

    /// docx 单次审批卡的作答按编号写进 docx 票据；sidecar 拒收时 revoke 让它作废。
    #[test]
    fn docx_approval_answer_is_recorded_and_revocable() {
        use office_docx::{docx_tickets, reasons, DocxTicketBinding};
        const ID: &str = "hitl-docx-thread:office:call-1";
        let binding = DocxTicketBinding {
            thread_id: "hitl-docx-thread".to_owned(),
            path: "C:/w/a.docx".to_owned(),
            change_set_sha256: "digest".to_owned(),
        };
        let now = approval_ticket::now_secs();
        docx_tickets().register(ID, binding.clone(), now).unwrap();
        assert!(record_answer("office", ID, true, true));
        // 同一张票据只能作答一次。
        assert!(!record_answer("office", ID, true, false));
        revoke(ID);
        assert_eq!(
            docx_tickets().consume(ID, &binding, now),
            Err(reasons::REPLAYED)
        );
        assert!(!record_answer("office", "unknown:office:call", true, false));
    }

    #[test]
    fn install_kinds_have_distinct_tool_names() {
        let mut names: Vec<_> = INSTALL_KINDS.iter().map(|kind| kind.tool_name()).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), INSTALL_KINDS.len());
    }
}
