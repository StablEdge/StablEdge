//! `/fork [序号|id]`：分叉对话（桥 `threads.fork`，同图形版侧栏「分叉」）。
//!
//! 分叉点、判拒、标题、模型都由宿主定，这里不传。两步同删除：第一次不带 `confirm`，能分叉时宿主回确认码，
//! 弹分叉卡（项目对话多一个 W：在独立工作树中分叉）；确认后再带 `confirm: true`（和 `worktree: true`）调。
//! 成了就切到新对话；本连接正在跑一轮或专注着时不切，只提示用 `/use` 切过去。

use serde_json::{json, Value};

use super::app::{shown, text};
use super::{split_target, ManageCard};
use crate::app::{App, Overlay, ThreadRef};
use crate::i18n::t;
use crate::protocol::threads_manage::{codes, methods, PARAM_CONFIRM, PARAM_WORKTREE};

impl App {
    pub(super) fn fork_command(&mut self, args: &str) {
        let (pick, rest) = split_target(args, self.listed.len());
        if !rest.is_empty() {
            return self.flash(t("tui:threads.usage.fork"));
        }
        let Some(target) = self.target(pick) else {
            return;
        };
        // 第一次不带 confirm：不能分叉时宿主回拒绝码，能分叉时回确认码和对话概要，什么都不做。
        match self.call(methods::THREADS_FORK, json!({ "thread_id": target.id })) {
            Err(error) => match ManageCard::fork_from_error(&error, &target.id) {
                Some(card) => self.overlay = Some(Overlay::ThreadsManage(Box::new(card))),
                // 宿主判拒（任务模式、没有已结束的回答等）是正常结果，只提示原因，不当失败。
                None if error.code == codes::FORK_REFUSED => self.warn(error.to_string()),
                None => self.fail(&error),
            },
            // 宿主没要确认就分叉了（不该发生）：照分叉完处理。
            Ok(child) => self.finish_fork(&child),
        }
    }

    /// 分叉卡上按了确认（`worktree`：按的是 W）。
    pub(super) fn confirm_fork(&mut self, card: &ManageCard, worktree: bool) {
        let mut params = json!({ "thread_id": card.id });
        params[PARAM_CONFIRM] = Value::Bool(true);
        if worktree {
            params[PARAM_WORKTREE] = Value::Bool(true);
        }
        match self.call(methods::THREADS_FORK, params) {
            Ok(child) => self.finish_fork(&child),
            Err(error) => self.fail(&error),
        }
    }

    /// 分叉成了：能切就切到新对话（同 `/use`），不能切就提示怎么切。
    fn finish_fork(&mut self, child: &Value) {
        let id = text(child, "id");
        let title = text(child, "title");
        let stay = t!(
            "tui:threads.forkedStay",
            title = shown(&title),
            id = id.as_str()
        );
        if id.is_empty() || self.turn.is_some() || self.is_focusing() {
            return self.notice(stay);
        }
        let workspace = child
            .get("workspace_uuid")
            .and_then(Value::as_str)
            .and_then(|uuid| self.workspace_name(uuid));
        let params = json!({ "thread_id": id, "limit": crate::commands::HISTORY_SEGMENTS });
        match self.call(crate::protocol::methods::THREADS_MESSAGES, params) {
            Ok(history) => {
                let shown_title = shown(&title);
                self.open_thread(
                    ThreadRef {
                        id,
                        title,
                        workspace,
                    },
                    &history,
                );
                self.refresh_model();
                self.notice(t!("tui:threads.forked", title = shown_title));
            }
            Err(error) => {
                self.fail(&error);
                self.notice(stay);
            }
        }
    }
}
