//! 跟随外部改动：执行 [`crate::sync::decide`] 的结果（重拉列表、当前对话的消息与模型）。
//! 跟随登录态（别处登出 / 换号 / 登入）在 `auth_follow.rs`，只有团队版有。

use std::time::Instant;

use serde_json::{json, Value};

use super::{Account, App, Screen, ThreadRef};
use crate::commands::DEFAULT_LIST;
use crate::i18n::t;
use crate::protocol::methods;
use crate::sync::{decide, Change, Context, Plan};

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

impl Account {
    /// 显示用的人名（Q-315）：宿主给了 `display_name` 就用它，老宿主没给就用用户名。
    pub fn shown_name(&self) -> &str {
        Some(self.display_name.as_str())
            .filter(|name| !name.is_empty())
            .unwrap_or(&self.username)
    }
}

impl App {
    /// 宿主推来 `threads_changed`。老宿主没有能力位时不会推，这里再挡一次。
    pub(super) fn on_threads_changed(&mut self, data: &Value) {
        let change = Change::parse(data);
        // 右侧对话栏的在跑 / 未读先记下（在能力位、屏幕判断之前；不影响下面的 decide）。
        self.sidebar_on_change(&change);
        if !self.sync.enabled || !matches!(self.screen, Screen::Chat) {
            return;
        }
        let ctx = Context {
            current: self.thread.as_ref().map(|t| t.id.as_str()),
            own_turn: self.turn.is_some() || self.sync.sending,
            echo_grace: self.sync.in_echo_grace(Instant::now()),
            busy_elsewhere: self.sync.busy_elsewhere,
        };
        let plan = decide(&change, &ctx);
        self.apply_sync_plan(&plan);
    }

    fn apply_sync_plan(&mut self, plan: &Plan) {
        if plan.reload_list {
            self.reload_listed();
        }
        if plan.deleted {
            self.thread = None;
            self.sync.reset_thread();
            self.warn(t("tui:chat.sync.deleted"));
            return;
        }
        self.sync.dirty_messages |= plan.defer_messages;
        self.sync.dirty_model |= plan.defer_model;
        if plan.reload_messages {
            self.reload_current_messages();
        }
        if plan.reload_model {
            self.refresh_model();
        }
        // 放在重拉之后：重拉走 `open_thread`，会把「别处在跑」清掉。
        if let Some(busy) = plan.busy_elsewhere {
            self.sync.busy_elsewhere = busy;
        }
    }

    /// 本连接的一轮结束（`turn_end`）：开始回声宽限，补拉这一轮里记了脏的。
    pub(super) fn sync_after_own_turn(&mut self) {
        self.sync.mark_own_change(Instant::now());
        if !self.sync.enabled {
            return;
        }
        let (messages, model) = (self.sync.dirty_messages, self.sync.dirty_model);
        self.sync.dirty_messages = false;
        self.sync.dirty_model = false;
        if messages {
            self.reload_current_messages();
        }
        if model {
            self.refresh_model();
        }
    }

    /// 重拉当前对话的消息：与 `/use` 同一个加载方法（清屏、回放历史，停在底部）。
    /// 拉失败不提示：下一次改动还会再拉。断线重连后也用它补上断开期间的内容。
    pub(super) fn reload_current_messages(&mut self) {
        let Some(current) = &self.thread else {
            return;
        };
        let thread = ThreadRef {
            id: current.id.clone(),
            title: current.title.clone(),
            workspace: current.workspace.clone(),
        };
        let limit = self.sync.paging.reload_limit();
        let params = json!({ "thread_id": thread.id, "limit": limit });
        if let Ok(history) = self.call(methods::THREADS_MESSAGES, params) {
            self.open_thread(thread, &history);
        }
    }

    /// 静默重拉对话列表（`/threads`、`/use 序号` 用的那份），顺带更新当前对话的标题。
    pub(super) fn reload_listed(&mut self) {
        // 没跑过 `/threads` 时按它的默认条数。
        let limit = self.sync.list_limit.unwrap_or(DEFAULT_LIST);
        let Ok(Value::Array(rows)) = self.call(methods::THREADS_LIST, json!({ "limit": limit }))
        else {
            return;
        };
        let listed: Vec<ThreadRef> = rows
            .iter()
            .map(|row| ThreadRef {
                id: s(row, "id").to_owned(),
                title: s(row, "title").to_owned(),
                workspace: row
                    .get("workspace_uuid")
                    .and_then(Value::as_str)
                    .and_then(|uuid| self.workspace_name(uuid)),
            })
            .collect();
        if let Some(thread) = self.thread.as_mut() {
            let renamed = listed
                .iter()
                .find(|row| row.id == thread.id && !row.title.is_empty());
            if let Some(row) = renamed {
                thread.title = row.title.clone();
            }
        }
        self.listed = listed;
    }
}
