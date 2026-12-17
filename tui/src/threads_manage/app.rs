//! 对话管理命令的执行：解析参数、调桥、弹删除确认卡、处理结果（分叉在 `fork.rs`）。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::card::{card_key, CardKey};
use super::{
    command_visible, rename_args, split_target, CardKind, ManageCard, Pick, DELETE_COMMAND,
    EXPORT_COMMAND, FORK_COMMAND, RENAME_COMMAND,
};
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::protocol::threads_manage::{codes, methods, PARAM_CONFIRM};

/// Ctrl+L 列完对话后追加的命令提示：命令名 → 那一段的语言键。
const LIST_HINTS: [(&str, &str); 4] = [
    (RENAME_COMMAND, "tui:threads.listHint.rename"),
    (DELETE_COMMAND, "tui:threads.listHint.delete"),
    (EXPORT_COMMAND, "tui:threads.listHint.export"),
    (FORK_COMMAND, "tui:threads.listHint.fork"),
];
/// 提示各段之间的分隔。
const HINT_SEPARATOR: &str = " · ";

/// 参数指到的对话。
pub(super) struct Target {
    pub(super) id: String,
    /// 知道的话（当前对话、列表里的）；直接给 id 时为空。
    pub(super) title: String,
}

pub(super) fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 提示里显示的标题：空的写「未命名」。
pub(super) fn shown(title: &str) -> String {
    match title {
        "" => t("tui:chat.threads.untitled"),
        named => named.to_owned(),
    }
}

impl App {
    /// `/rename`、`/delete`、`/export`、`/fork`（`commands::run_command` 分派过来）。宿主没列能力时只提示升级。
    pub fn manage_thread(&mut self, name: &str, args: &str) {
        if command_visible(name) != Some(true) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        match name {
            RENAME_COMMAND => self.rename_command(args),
            DELETE_COMMAND => self.delete_command(args),
            FORK_COMMAND => self.fork_command(args),
            _ => self.export_command(args),
        }
    }

    pub(super) fn target(&mut self, pick: Pick<'_>) -> Option<Target> {
        let of = |id: &str, title: &str| Target {
            id: id.to_owned(),
            title: title.to_owned(),
        };
        let found = match pick {
            Pick::Current => self.thread.as_ref().map(|t| of(&t.id, &t.title)),
            Pick::Listed(i) => self.listed.get(i).map(|t| of(&t.id, &t.title)),
            Pick::Id(id) => Some(of(id, "")),
        };
        if found.is_none() {
            self.flash(t("tui:chat.noThread"));
        }
        found
    }

    /// 删的是当前对话而本连接正在上面跑一轮或专注着：不删，提示先停下（返回 true）。
    fn delete_blocked(&mut self, id: &str) -> bool {
        if self.thread.as_ref().is_none_or(|t| t.id != id) {
            return false;
        }
        let key = if self.turn.is_some() {
            "tui:chat.busyTurn"
        } else if self.is_focusing() {
            "tui:focus.locked.thread"
        } else {
            return false;
        };
        self.flash(t(key));
        true
    }

    fn rename_command(&mut self, args: &str) {
        let (pick, title) = rename_args(args, self.listed.len());
        if title.is_empty() {
            return self.flash(t("tui:threads.usage.rename"));
        }
        let Some(target) = self.target(pick) else {
            return;
        };
        let params = json!({ "thread_id": target.id, "title": title });
        match self.call(methods::THREADS_RENAME, params) {
            Ok(row) => {
                let title = text(&row, "title");
                for known in self.thread.iter_mut().chain(self.listed.iter_mut()) {
                    if known.id == target.id {
                        known.title.clone_from(&title);
                    }
                }
                self.notice(t!("tui:threads.renamed", title = shown(&title)));
            }
            Err(error) => self.fail(&error),
        }
    }

    fn delete_command(&mut self, args: &str) {
        let (pick, rest) = split_target(args, self.listed.len());
        if !rest.is_empty() {
            return self.flash(t("tui:threads.usage.delete"));
        }
        let Some(target) = self.target(pick) else {
            return;
        };
        if self.delete_blocked(&target.id) {
            return;
        }
        // 第一次不带 confirm：宿主什么都不做，回确认码和对话概要。
        match self.call(methods::THREADS_DELETE, json!({ "thread_id": target.id })) {
            Err(error) => match ManageCard::from_error(&error, &target.id) {
                Some(card) => self.overlay = Some(Overlay::ThreadsManage(Box::new(card))),
                None => self.fail(&error),
            },
            // 宿主没要确认就删了（不该发生）：照删完处理。
            Ok(_) => {
                let current = self.thread.as_ref().is_some_and(|t| t.id == target.id);
                self.finish_delete(&target.title, current);
            }
        }
    }

    /// 确认卡上的按键（`app::keys` 交过来，卡已从 `overlay` 取下）。
    pub(crate) fn manage_card_key(&mut self, card: Box<ManageCard>, key: KeyEvent) {
        let fork = matches!(card.kind, CardKind::Fork { .. });
        match (card_key(card.kind, &key), fork) {
            (CardKey::Keep, _) => self.overlay = Some(Overlay::ThreadsManage(card)),
            (CardKey::Cancel, false) => self.flash(t("tui:threads.deleteCancelled")),
            (CardKey::Cancel, true) => self.flash(t("tui:threads.forkCancelled")),
            (CardKey::Confirm, false) => self.confirm_delete(&card),
            (CardKey::Confirm, true) => self.confirm_fork(&card, false),
            (CardKey::ConfirmWorktree, _) => self.confirm_fork(&card, true),
        }
    }

    fn confirm_delete(&mut self, card: &ManageCard) {
        if self.delete_blocked(&card.id) {
            return;
        }
        // 删的是当前对话：先放下它，等应答时先到的 `threads_changed {deleted}` 就不会报成「在别处删了」；
        // 没删成再放回去。
        let is_current = self.thread.as_ref().is_some_and(|t| t.id == card.id);
        let current = if is_current { self.thread.take() } else { None };
        let mut params = json!({ "thread_id": card.id });
        params[PARAM_CONFIRM] = Value::Bool(true);
        match self.call(methods::THREADS_DELETE, params) {
            Ok(_) => self.finish_delete(&card.title, current.is_some()),
            Err(error) => {
                if self.thread.is_none() {
                    self.thread = current;
                }
                self.fail(&error);
            }
        }
    }

    /// 删完：删的是当前对话就清屏、回到「没进对话」（下一句话会新建一条）。
    fn finish_delete(&mut self, title: &str, was_current: bool) {
        if was_current {
            self.thread = None;
            self.sync.reset_thread();
            self.transcript.clear();
        }
        self.notice(t!("tui:threads.deleted", title = shown(title)));
    }

    fn export_command(&mut self, args: &str) {
        // `[序号|id] [目录]`：第一个词不指对话时整段都是目录。
        let (pick, dir) = split_target(args, self.listed.len());
        let Some(target) = self.target(pick) else {
            return;
        };
        let mut params = json!({ "thread_id": target.id });
        if !dir.is_empty() {
            params["dir"] = Value::from(dir);
        }
        match self.call(methods::THREADS_EXPORT, params) {
            Ok(done) => self.notice(t!("tui:threads.exported", path = text(&done, "path"))),
            Err(error) => {
                self.fail(&error);
                if error.code == codes::EXPORT_FAILED {
                    self.flash(t("tui:threads.exportRetry"));
                }
            }
        }
    }

    /// Ctrl+L 列完对话后追加一行：能用的管理命令怎么用（宿主没列能力时不提）。
    pub(crate) fn threads_list_hint(&mut self) {
        if self.listed.is_empty() {
            return;
        }
        let parts: Vec<String> = LIST_HINTS
            .iter()
            .filter(|(name, _)| command_visible(name) == Some(true))
            .map(|(_, key)| t(key))
            .collect();
        if !parts.is_empty() {
            self.notice(parts.join(HINT_SEPARATOR));
        }
    }
}
