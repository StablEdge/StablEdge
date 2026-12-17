//! [`Host`] 的真实现：账号核对与作答走 `AppState` 与 sidecar，补全卡面与执行分到各卡的文件。

use serde_json::Value;

use super::flow::Host;
use super::registry::{Card, CardKey};
#[cfg(not(feature = "me"))]
use super::team_cards;
use super::{phone_lock, task_action_exec, task_dispatch_exec, Executed, Kind, Plan, Refusal};
use crate::commands::agent::hitl::agent_submit_question_answer_inner;
use crate::state::{AccountScopeToken, AppState};

/// sidecar 作答应答里「收下了」的字段；旧 sidecar 不带时按收下。
const ACCEPTED_FIELD: &str = "accepted";

pub(crate) struct AppHost {
    state: &'static AppState,
}

impl AppHost {
    pub fn new(state: &'static AppState) -> Self {
        Self { state }
    }
}

/// 把作答交给 sidecar：`Ok(sidecar 是否收下)`，提交不出去回 `Err(码: 原因)`。
pub(super) async fn submit_answer(
    state: &AppState,
    question_id: &str,
    body: String,
) -> Result<bool, String> {
    match agent_submit_question_answer_inner(state, question_id.to_owned(), body).await {
        Ok(reply) => Ok(reply.get(ACCEPTED_FIELD).and_then(Value::as_bool) != Some(false)),
        Err(error) => Err(format!("{}: {}", error.code, error.message)),
    }
}

impl Host for AppHost {
    fn scope_current(&self, scope: &AccountScopeToken) -> bool {
        self.state.account_scope_token_is_current(scope)
    }

    fn claim_phone(&self, question_id: &str) -> bool {
        phone_lock::claim(question_id)
    }

    fn settle_phone(&self, question_id: &str, resolved: bool) {
        phone_lock::settle(question_id, resolved);
    }

    async fn enrich(&self, card: &Card, view: Value, edits: &Value) -> Result<Value, Refusal> {
        match card.kind {
            #[cfg(not(feature = "me"))]
            Kind::Share => team_cards::share_view(self.state, card, edits).await,
            #[cfg(not(feature = "me"))]
            Kind::TaskDispatch => Ok(team_cards::with_directory(self.state, view).await),
            // 个人版没有同事目录，派待办卡只按题面显示。
            #[cfg(feature = "me")]
            Kind::TaskDispatch => {
                let _ = (card, edits);
                Ok(view)
            }
            Kind::TaskAction => Ok(view),
        }
    }

    async fn execute(
        &self,
        key: &CardKey,
        plan: Plan,
        scope: AccountScopeToken,
    ) -> Result<Executed, Refusal> {
        let state = self.state;
        let outcome = match plan {
            // 与手机确认抢同一个执行权：手机先派出的，这里回「已了结」。
            Plan::Dispatch(spec) => task_dispatch_exec::run_once(state, key, &spec, &scope).await?,
            Plan::Action(plan) => task_action_exec::run(state, &plan, &scope).await,
            #[cfg(not(feature = "me"))]
            Plan::Ext(plan) => team_cards::ext_run(state, &plan, &scope).await,
            #[cfg(not(feature = "me"))]
            Plan::Share(plan) => {
                let sent = team_cards::share_run_once(state, key, &plan, &scope).await?;
                return Ok(Executed {
                    outcome: sent.outcome,
                    metadata_saved: sent.metadata_saved,
                });
            }
        };
        Ok(Executed::plain(outcome))
    }

    async fn answer(&self, question_id: &str, body: String) -> Result<bool, String> {
        submit_answer(self.state, question_id, body).await
    }
}
