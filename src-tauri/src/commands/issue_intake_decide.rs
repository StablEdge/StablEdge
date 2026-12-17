//! 外部任务准入（41-3）里纯终端宿主也要用的主体（不带 tauri 类型）：本人接入、本人拒绝、读一条。
//!
//! 从 `issue_intake.rs` 原样移出；图形版的 `issue_intake_accept` / `issue_intake_reject` 只转发到这里，
//! 确认卡宿主执行（[`crate::confirm_cards`]）直接调。

use super::issue_intake_followup;
use super::issue_new_thread::new_thread;
use super::issue_store::{announce, with_store};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeItem};
use crate::issues::intake::{agent_accept, external_accept, handoff_rules};
use crate::issues::intake::{runtime, store as intake_store, writeback};
use crate::issues::mandate::Policy;
use crate::issues::{rows, store};
use crate::state::{AccountScopeToken, AppState};

/// 本人点「接入」：建任务并按 41-2 签授权（外部发起人，档位不超过来源上限）。
/// 外部来源选了 Agent 时交给 Agent（Q175-D5）：只有本人确认的这条路是「本人点接入」。
pub(crate) async fn accept(
    state: &AppState,
    id: String,
    input: IntakeAcceptInput,
    scope_token: &AccountScopeToken,
) -> CommandResult<IntakeItem> {
    // 外部来源交给 Agent：先回拉 `thread_followup` 评论（要联网，不持账号写锁、不开库；失败不挡接入）。
    require_current_scope(state, Some(scope_token), "issue_intake_accept")?;
    let followup = issue_intake_followup::prefetch(state, &id, &input).await;
    let _guard = account_write_guard(state, scope_token, "issue_intake_accept").await?;
    let (item, record) = with_store(state.user_root(), move |conn, root| {
        let now = store::now_ms();
        let row = intake_store::get(conn, &id)?;
        let issue_id = match &row.item.agent {
            // Agent 待办：负责人最终是「新开对话」时，先在来源对话的项目里建好对话。
            Some(agent) => {
                // 已处理过的不再新开对话，免得留下空对话。
                decide::ensure_pending(&row)?;
                let created = match agent_accept::final_assignee(&input, agent) {
                    IntakeAssignee::NewThread => Some(new_thread(
                        root,
                        &decide::issue_title(&row, &input),
                        agent.origin_workspace_uuid.as_deref(),
                        None,
                    )?),
                    IntakeAssignee::ExistingThread | IntakeAssignee::SelfUser => None,
                };
                agent_accept::accept(
                    conn,
                    &id,
                    &input,
                    created.as_deref(),
                    &Policy::current(),
                    now,
                )?
            }
            // 外部来源交给 Agent（Q175-D5）：本人点的「接入」，档位封顶「只做到本地」。
            None if handoff_rules::wants_handoff(&input) => {
                decide::ensure_pending(&row)?;
                let allowed = row.item.handoff_allowed;
                let created = match input.assignee {
                    Some(IntakeAssignee::NewThread) if allowed => Some(new_thread(
                        root,
                        &decide::issue_title(&row, &input),
                        None,
                        None,
                    )?),
                    _ => None,
                };
                external_accept::accept(
                    conn,
                    &id,
                    &input,
                    Decider::SelfUser,
                    external_accept::HandoffExtras {
                        new_thread: created.as_deref(),
                        followup: followup.as_deref(),
                    },
                    &Policy::current(),
                    now,
                )?
            }
            None => decide::accept(
                conn,
                &id,
                &input,
                Decider::SelfUser,
                &Policy::current(),
                now,
            )?,
        };
        writeback::enqueue_intake_receipt_or_warn(conn, &issue_id, now);
        let record = rows::get(conn, &issue_id, now)?.record;
        Ok((intake_store::get(conn, &id)?.item, record))
    })
    .await?;
    runtime::announce(Some(&item.id));
    announce(&record);
    runtime::poll_now();
    Ok(item)
}

/// 本人点「拒绝」：记原因，回复来源（持久化队列，先落库再发）。
pub(crate) async fn reject(
    state: &AppState,
    id: String,
    reason: String,
    scope_token: &AccountScopeToken,
) -> CommandResult<IntakeItem> {
    let _guard = account_write_guard(state, scope_token, "issue_intake_reject").await?;
    let item = with_store(state.user_root(), move |conn, _| {
        decide::reject(conn, &id, &reason, store::now_ms())?;
        Ok(intake_store::get(conn, &id)?.item)
    })
    .await?;
    runtime::announce(Some(&item.id));
    runtime::poll_now();
    Ok(item)
}

/// 读一条待接入（只读，不拿账号写锁）。
pub(crate) async fn get(state: &AppState, id: String) -> CommandResult<IntakeItem> {
    with_store(state.user_root(), move |conn, _| {
        Ok(intake_store::get(conn, &id)?.item)
    })
    .await
}
