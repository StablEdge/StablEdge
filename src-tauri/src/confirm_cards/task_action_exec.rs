//! 任务操作卡的真实执行（照图形版 `taskActionRun.ts`、`taskActionTargets.ts`、`todoAccept.ts`），
//! 只调已有命令的主体：
//! - accept：同事派来的先 `issue_colleague_task_core::action`（accept），再按 `to_thread` 改派
//!   （`issue_colleague::reassign`）；待接入走 `issue_intake_decide::accept`；被拒回来的直接改派。
//! - decline：同事派来的走 core（decline）；待接入走 `issue_intake_decide::reject`。
//! - approve / return：`review_via=colleague` 是派发人批准 / 退回，通过带留言时再回复到这条派任务；
//!   `thread` 是本人验收 `issue_store::host::review`。
//!
//! 与图形版的差别：图形版先在待办页的 store 里找「同事派来、还没接受的」那一条，找不到报
//! `ISSUE_ITEM_NOT_PENDING`；宿主没有那份列表，直接按 share_uuid 执行，不在待接时报命令自己的错误码。
//! 经 UB 的那两步在登记点 `team_cards`；StablEdge Me 没有同事派任务，回「派给同事还没开放」。

use super::task_action::{
    codes, done_receipt, failed_receipt, split_key, with_message, Action, ActionPlan, ActionSpec,
    ReviewVia, ToThread,
};
use super::task_action_intake::intake_input;
#[cfg(not(feature = "me"))]
use super::team_cards;
use super::{markers, Outcome};
use crate::commands::error::SerializableError;
use crate::commands::issue_colleague::reassign;
use crate::commands::issue_intake_decide;
use crate::commands::issue_store::host as issue_host;
use crate::issues::codes::{ISSUE_INTAKE_NOT_FOUND, ISSUE_NOT_FOUND};
use crate::issues::colleague::actions::TaskAction;
use crate::issues::colleague::model::{
    IssueColleagueActionResult, IssueColleagueInfo, IssueReassignInput,
};
use crate::issues::intake::types::{IntakeItem, IntakeState};
use crate::issues::model::AssigneeKind;
use crate::issues::pending_item::PendingSource;
use crate::issues::service::declined_back;
use crate::state::{AccountScopeToken, AppState};

/// 执行失败沿用命令的错误（码 + 说明）；回执见 [`receipt_of`]。
type Done<T> = Result<T, SerializableError>;

fn failure(code: &str) -> SerializableError {
    SerializableError::new(code, "")
}

fn not_pending() -> SerializableError {
    failure(codes::NOT_PENDING)
}

/// 读不到（`missing` 码）算「不在等」，别的错误原样带出。
fn missing_as_not_pending(error: SerializableError, missing: &str) -> SerializableError {
    if error.code == missing {
        not_pending()
    } else {
        error
    }
}

/// 失败回执：命令没给码时用 `ISSUE_ACTION_EXEC_FAILED`。
fn receipt_of(error: &SerializableError) -> String {
    let code = if error.code.is_empty() {
        codes::FAILED
    } else {
        error.code.as_str()
    };
    failed_receipt(code, &error.message)
}

/// 实际发出的留言与没发出时的码（没发留言或发成了为空）。
#[derive(Debug, Default)]
struct Sent {
    text: String,
    failed_code: String,
}

/// `item_key` 指的那一条待办：同事派来、还没接受的（share_uuid）/ 还在 pending 的待接入 /
/// 我派给同事、被拒回来的（任务 id）。
enum Target {
    Offer(String),
    Intake(Box<IntakeItem>),
    Declined(String),
}

/// 执行用的宿主与卡到达时的账号。
struct Exec<'a> {
    state: &'a AppState,
    scope: &'a AccountScopeToken,
}

impl Exec<'_> {
    async fn resolve(&self, item_key: &str) -> Done<Target> {
        let (source, raw) = split_key(item_key).ok_or_else(|| failure(codes::TARGET_MISSING))?;
        if source == PendingSource::ColleagueTask.as_str() {
            return Ok(Target::Offer(raw.to_owned()));
        }
        if source == PendingSource::DeclinedBack.as_str() {
            let issue = issue_host::get(self.state, raw.to_owned())
                .await
                .map_err(|e| missing_as_not_pending(e, ISSUE_NOT_FOUND))?;
            if !declined_back(&issue) {
                return Err(not_pending());
            }
            return Ok(Target::Declined(issue.id));
        }
        let item = issue_intake_decide::get(self.state, raw.to_owned())
            .await
            .map_err(|e| missing_as_not_pending(e, ISSUE_INTAKE_NOT_FOUND))?;
        if item.state != IntakeState::Pending {
            return Err(not_pending());
        }
        Ok(Target::Intake(Box::new(item)))
    }

    #[cfg(not(feature = "me"))]
    async fn colleague(
        &self,
        share_uuid: String,
        action: TaskAction,
        text: Option<String>,
    ) -> Done<IssueColleagueActionResult> {
        team_cards::colleague_action(self.state, self.scope, share_uuid, action, text).await
    }

    /// Me：没有同事派任务，回「派给同事还没开放」。
    #[cfg(feature = "me")]
    async fn colleague(
        &self,
        _: String,
        _: TaskAction,
        _: Option<String>,
    ) -> Done<IssueColleagueActionResult> {
        let e = crate::issues::colleague::assign::disabled();
        Err(SerializableError::new(e.code, e.message))
    }

    /// 改派：`Some(thread)` 交给那条对话，`None` 交给 Agent 新开的对话；`to_self` 交回本人。
    async fn move_to(&self, issue_id: String, to_self: bool, thread: Option<String>) -> Done<()> {
        let kind = if to_self {
            AssigneeKind::SelfUser
        } else {
            AssigneeKind::Agent
        };
        let input = IssueReassignInput {
            kind: Some(kind),
            assignee_thread_id: thread,
            ..IssueReassignInput::default()
        };
        reassign(self.state, issue_id, input, self.scope.clone()).await?;
        Ok(())
    }

    async fn accept(&self, plan: &ActionPlan) -> Done<()> {
        let to = plan.spec.to_thread;
        let thread = (to == ToThread::This).then(|| plan.thread_id.clone());
        match self.resolve(&plan.spec.item_key).await? {
            Target::Offer(share_uuid) => {
                let result = self.colleague(share_uuid, TaskAction::Accept, None).await?;
                // 接受成功、本机待办没建好（说明同图形版 `TodoAcceptedWithoutIssueError`）。
                let issue = result.issue.ok_or_else(|| {
                    SerializableError::new(
                        codes::ACCEPTED_WITHOUT_ISSUE,
                        "colleague task accepted but no local issue",
                    )
                })?;
                // 同事任务接受后本机待办默认在本人手上；交给本对话 / 新对话再改派一次。
                if to == ToThread::SelfUser {
                    return Ok(());
                }
                self.move_to(issue.id, false, thread).await
            }
            Target::Intake(item) => {
                let input = intake_input(&item, to, &plan.thread_id);
                issue_intake_decide::accept(self.state, item.id.clone(), input, self.scope).await?;
                Ok(())
            }
            Target::Declined(issue_id) => {
                self.move_to(issue_id, to == ToThread::SelfUser, thread)
                    .await
            }
        }
    }

    async fn decline(&self, spec: &ActionSpec) -> Done<()> {
        match self.resolve(&spec.item_key).await? {
            Target::Offer(share_uuid) => {
                let reason = Some(spec.reason.clone());
                self.colleague(share_uuid, TaskAction::Decline, reason)
                    .await?;
            }
            Target::Intake(item) => {
                let (id, reason) = (item.id.clone(), spec.reason.clone());
                issue_intake_decide::reject(self.state, id, reason, self.scope).await?;
            }
            // 被拒回来的那条没有「拒绝」（sidecar 出卡前已拦）；万一走到这里也不动它。
            Target::Declined(_) => return Err(not_pending()),
        }
        Ok(())
    }

    /// 通过之后把留言作为一条回复发到这条派任务；失败只记码，不回滚「通过」。
    async fn send_comment(&self, info: &IssueColleagueInfo, body: String) -> Sent {
        #[cfg(not(feature = "me"))]
        let failed_code = team_cards::colleague_comment(self.state, info, &body).await;
        #[cfg(feature = "me")]
        let failed_code = {
            let _ = info;
            crate::issues::codes::ISSUE_COLLEAGUE_DISABLED.to_owned()
        };
        Sent {
            text: body,
            failed_code,
        }
    }

    async fn review(&self, spec: &ActionSpec, approve: bool) -> Done<Sent> {
        let original = if approve { &spec.comment } else { &spec.reason };
        let text = original.trim().to_owned();
        match spec.review_via {
            Some(ReviewVia::Colleague) => {
                let issue = issue_host::get(self.state, spec.issue_id.clone())
                    .await
                    .map_err(|e| missing_as_not_pending(e, ISSUE_NOT_FOUND))?;
                let info = issue
                    .colleague
                    .filter(|info| !info.share_uuid.is_empty())
                    .ok_or_else(not_pending)?;
                let words = Some(text.clone()).filter(|t| !approve && !t.is_empty());
                let action = if approve {
                    TaskAction::Approve
                } else {
                    TaskAction::Return
                };
                let share_uuid = info.share_uuid.clone();
                self.colleague(share_uuid, action, words).await?;
                if !approve || text.is_empty() {
                    return Ok(Sent {
                        text,
                        ..Sent::default()
                    });
                }
                Ok(self.send_comment(&info, text).await)
            }
            Some(ReviewVia::Thread) => {
                let id = spec.issue_id.clone();
                issue_host::review(self.state, id, approve, text.clone(), self.scope).await?;
                Ok(Sent {
                    text,
                    ..Sent::default()
                })
            }
            None => Err(not_pending()),
        }
    }

    async fn perform(&self, plan: &ActionPlan) -> Done<Sent> {
        match plan.spec.action {
            Action::Accept => self.accept(plan).await.map(|()| Sent::default()),
            Action::Decline => self.decline(&plan.spec).await.map(|()| Sent::default()),
            Action::Approve => self.review(&plan.spec, true).await,
            Action::Return => self.review(&plan.spec, false).await,
        }
    }
}

/// 执行本人确认的动作，不回错误：成功 `task_action_done` + 回执（验收时追加实际发出的留言），
/// 失败 `task_action_failed` + `CODE: 说明`。
pub(crate) async fn run(state: &AppState, plan: &ActionPlan, scope: &AccountScopeToken) -> Outcome {
    match (Exec { state, scope }).perform(plan).await {
        Ok(sent) => Outcome {
            marker: markers::ACTION_DONE,
            receipt: with_message(done_receipt(&plan.spec), &sent.text, &sent.failed_code),
        },
        Err(error) => Outcome {
            marker: markers::ACTION_FAILED,
            receipt: receipt_of(&error),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_receipts_keep_the_command_code_or_fall_back() {
        let kept = receipt_of(&SerializableError::new("ISSUE_X", "说明"));
        assert_eq!(kept, "ISSUE_X: 说明");
        let blank = receipt_of(&SerializableError::new("", "说明"));
        assert_eq!(blank, "ISSUE_ACTION_EXEC_FAILED: 说明");
        assert_eq!(receipt_of(&not_pending()), "ISSUE_ITEM_NOT_PENDING");
        let as_missing =
            |code: &str| missing_as_not_pending(SerializableError::new(code, "x"), "M");
        assert_eq!(as_missing("M").code, codes::NOT_PENDING);
        assert_eq!(as_missing("ISSUE_STORE_FAILED").code, "ISSUE_STORE_FAILED");
    }
}
