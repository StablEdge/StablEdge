//! 派发卡的真实执行：建任务走 `issue_store::host::create`，派出走 `issue_colleague::reassign`
//! （与图形版 `createDispatch.ts` 调的是同两条命令的主体）。
//!
//! 终端确认和手机确认（纯终端宿主替手机执行）都经 [`run_once`]：与转发卡同一道执行闸
//! （`share_memo`），同一张卡只派一次，后到的一方得到「已了结」。

use chrono::{Local, SecondsFormat, TimeZone};

use super::registry::CardKey;
use super::task_dispatch::{receipt_text, run, Colleague, DispatchOps, DispatchSpec};
use super::{markers, share_memo, Outcome, Refusal};
use crate::commands::error::SerializableError;
use crate::commands::issue_colleague::reassign;
use crate::commands::issue_store::host as issue_host;
use crate::issues::colleague::model::IssueReassignInput;
use crate::issues::model::{AssigneeKind, IssueCreateInput, ReviewerKind};
use crate::state::{AccountScopeToken, AppState};

/// 截止（毫秒）→ 发给 UB 的带本机偏移 ISO（同图形版 `toDueWire`，如 `2026-11-05T18:00:00+08:00`）。
pub(crate) fn due_wire(due_at: Option<i64>) -> Option<String> {
    let at = Local.timestamp_millis_opt(due_at?).single()?;
    Some(at.to_rfc3339_opts(SecondsFormat::Secs, false))
}

/// 按「自己」建任务的输入（同图形版 `dispatchRun.ts`：本人验收、默认档位、不合并、无链接）。
fn create_input(spec: &DispatchSpec) -> IssueCreateInput {
    IssueCreateInput {
        title: spec.title.clone(),
        description: spec.description.clone(),
        acceptance: spec.acceptance.clone(),
        priority: spec
            .priority
            .and_then(|p| i32::try_from(p).ok())
            .unwrap_or(0),
        due_at: spec.due_at,
        assignee_kind: AssigneeKind::SelfUser,
        assignee_thread_id: None,
        workspace_uuid: None,
        reviewer_kind: Some(ReviewerKind::Human),
        reviewer_thread_id: None,
        max_tier: None,
        merge_on_accept: false,
        links: Vec::new(),
        source: None,
        issue_type: None,
        sync_routes: Vec::new(),
        model_key: None,
    }
}

fn code_of(error: SerializableError) -> String {
    error.code
}

pub(crate) struct AppDispatch<'a> {
    pub state: &'a AppState,
    pub scope: &'a AccountScopeToken,
}

impl DispatchOps for AppDispatch<'_> {
    async fn create(&self, spec: &DispatchSpec) -> Result<String, String> {
        issue_host::create(self.state, create_input(spec), self.scope)
            .await
            .map(|record| record.id)
            .map_err(code_of)
    }

    async fn assign(
        &self,
        issue_id: &str,
        colleague: &Colleague,
        due_at: Option<i64>,
    ) -> Result<(), String> {
        let input = IssueReassignInput {
            kind: Some(AssigneeKind::Colleague),
            colleague_user_uuid: Some(colleague.user_uuid.clone()),
            colleague_display: Some(colleague.name.clone()),
            due_wire: due_wire(due_at),
            note: None,
            ..IssueReassignInput::default()
        };
        reassign(self.state, issue_id.to_owned(), input, self.scope.clone())
            .await
            .map(|_| ())
            .map_err(code_of)
    }
}

/// 抢执行权、逐人建任务并派出。派发卡一走完就了结（逐人结果在回执里，整张卡总是 `task_dispatched`），
/// 之后另一条路再执行回「已了结」；正在执行回「执行中」。
pub(crate) async fn run_once_with<O: DispatchOps>(
    ops: &O,
    key: &CardKey,
    spec: &DispatchSpec,
) -> Result<Outcome, Refusal> {
    share_memo::begin(key)?;
    let receipts = run(ops, spec).await;
    let outcome = Outcome {
        marker: markers::DISPATCHED,
        receipt: receipt_text(&receipts),
    };
    share_memo::finish(key, Some(outcome.marker));
    Ok(outcome)
}

/// [`run_once_with`] 的真实现（终端确认 `AppHost::execute` 与手机确认共用）。
pub(crate) async fn run_once(
    state: &AppState,
    key: &CardKey,
    spec: &DispatchSpec,
    scope: &AccountScopeToken,
) -> Result<Outcome, Refusal> {
    run_once_with(&AppDispatch { state, scope }, key, spec).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_wire_carries_local_offset() {
        assert_eq!(due_wire(None), None);
        let wire = due_wire(Some(1_762_336_800_000)).unwrap();
        // 不带毫秒、带偏移（`+08:00` 或 `+00:00` 之类，不写 `Z`）。
        assert_eq!(wire.len(), "2025-11-05T18:00:00+08:00".len());
        assert!(!wire.ends_with('Z'));
    }
}
