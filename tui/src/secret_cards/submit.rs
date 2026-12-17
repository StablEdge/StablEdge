//! 密钥卡提交（`question.secret_submit`）和了结后的收尾。

use serde_json::Value;

use super::{failure, group_problem, Failure, Kind, SecretCard, GROUP};
use crate::app::App;
use crate::hitl::Prompt;
use crate::protocol::account::{actions, methods};

impl App {
    /// 交一张密钥卡：先本地查必填、密钥卡先做组容量预检（D2），再交给宿主。
    pub(super) fn submit_secret(&mut self, mut card: Box<SecretCard>, action: &'static str) {
        if action != actions::DECLINE {
            if let Some(at) = card.missing() {
                card.error = Some(t!("tui:secret.required", field = card.inputs[at].label()));
                card.focus = at;
                return self.prompts.push_front(Prompt::Secret(card));
            }
            if card.kind == Kind::SecretEnv && !self.group_fits(&mut card) {
                return self.prompts.push_front(Prompt::Secret(card));
            }
        }
        match self.call(methods::QUESTION_SECRET_SUBMIT, card.params(action)) {
            Ok(reply) => self.secret_resolved(*card, action, &reply),
            Err(error) => match failure(&error) {
                Failure::Close(text) => {
                    self.warn(text);
                    self.secret_finished(*card);
                }
                // 换过账号只能拒绝：替用户改成拒绝交一次（拒绝本身再失败就收起）。
                Failure::Decline(text) if action != actions::DECLINE => {
                    self.warn(text);
                    self.submit_secret(card, actions::DECLINE);
                }
                Failure::Decline(text) => {
                    self.warn(text);
                    self.secret_finished(*card);
                }
                Failure::Field { field, text } => {
                    card.error = Some(text);
                    card.focus_field(&field);
                    self.prompts.push_front(Prompt::Secret(card));
                }
                Failure::Stay(text) => {
                    card.error = Some(text);
                    self.prompts.push_front(Prompt::Secret(card));
                }
            },
        }
    }

    /// 组名放进去后超没超上限；超了停在组名栏。预检本身失败不挡保存：写入时宿主照样查
    /// （回 `SECRET_ENV_GROUP_FULL`，按写入失败提示）。
    fn group_fits(&mut self, card: &mut SecretCard) -> bool {
        let group = card.group().unwrap_or_default().to_owned();
        if group.is_empty() {
            return true;
        }
        let params = card.params(actions::CHECK_GROUP);
        let Ok(reply) = self.call(methods::QUESTION_SECRET_SUBMIT, params) else {
            return true;
        };
        match group_problem(&reply, &group) {
            None => true,
            Some(problem) => {
                card.error = Some(problem);
                card.focus_field(GROUP);
                false
            }
        }
    }

    fn secret_resolved(&mut self, card: SecretCard, action: &str, reply: &Value) {
        self.notice(card.summary(action));
        let submitted = reply.get("submitted").and_then(Value::as_bool) == Some(true);
        if submitted && reply.get("accepted").and_then(Value::as_bool) != Some(true) {
            self.warn(t!("tui:secret.savedButClosed"));
        }
        self.secret_finished(card);
    }

    /// 卡了结或收起：挂在它上面的作答交给同一次提问里还没了结的下一张密钥卡，没有了就交。
    fn secret_finished(&mut self, mut card: SecretCard) {
        let Some(question) = card.deferred.take() else {
            return;
        };
        if let Some(question) = self.defer_question(*question) {
            self.submit_question(question);
        }
    }
}
