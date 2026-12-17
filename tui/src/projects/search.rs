//! `/search <词>`、`/archived …`、`/archive [序号|id]`（N4 / N5）。列出来的对话填进 `/use N` 用的列表，
//! `/archived restore N`、`/archived purge N` 也按它数。

use serde_json::{json, Value};

use super::args::{quoted, text, Opts, FLAG_CONFIRM};
use super::{confirm_text, view, ARCHIVED_COMMAND};
use crate::app::{App, ThreadRef};
use crate::protocol::projects::{codes, fields, methods, params};
use crate::threads_manage::{split_target, Pick};

/// `/archived` 的子命令。
const SUB_RESTORE: &str = "restore";
const SUB_PURGE: &str = "purge";
/// 对话 id 的前缀：参数以它开头就当 id。
const THREAD_ID_PREFIX: &str = "thread-";

fn rows<'a>(reply: &'a Value, field: &str) -> &'a [Value] {
    reply
        .get(field)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

impl App {
    pub(super) fn search_command(&mut self, query: &str) {
        if query.is_empty() {
            return self.flash(t!("tui:projects.usage.search"));
        }
        let reply = match self.call(methods::THREADS_SEARCH, json!({ (params::QUERY): query })) {
            Ok(reply) => reply,
            Err(error) if error.code == codes::SEARCH_QUERY_EMPTY => {
                return self.flash(t!("tui:projects.usage.search"));
            }
            Err(error) => return self.fail(&error),
        };
        let hits = rows(&reply, fields::HITS);
        if hits.is_empty() {
            return self.notice(t!("tui:projects.search.empty", query = query));
        }
        let heading = t!(
            "tui:projects.search.heading",
            query = query,
            count = hits.len()
        );
        let more = reply.get(fields::LIMITED).and_then(Value::as_bool) == Some(true);
        self.list_found(heading, hits, "snippet", more);
    }

    pub(super) fn archived_command(&mut self, opts: &Opts) {
        match opts.word(0) {
            Some(SUB_RESTORE) => self.restore_thread(opts),
            Some(SUB_PURGE) => self.purge_thread(opts),
            _ => self.list_archived(&opts.rest(0)),
        }
    }

    fn list_archived(&mut self, query: &str) {
        let mut params = json!({});
        if !query.is_empty() {
            params[params::QUERY] = Value::from(query);
        }
        let reply = match self.call(methods::THREADS_ARCHIVED_LIST, params) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let items = rows(&reply, fields::ITEMS);
        if items.is_empty() {
            return self.notice(t!("tui:projects.archived.empty"));
        }
        let heading = t!("tui:projects.archived.heading", count = items.len());
        let more = reply.get(fields::MORE).and_then(Value::as_bool) == Some(true);
        self.list_found(heading, items, "project_name", more);
        let still_hidden = items
            .iter()
            .any(|item| item.get("restore_still_hidden").and_then(Value::as_bool) == Some(true));
        if still_hidden {
            self.notice(t!("tui:projects.archived.projectArchived"));
        }
        self.notice(t!("tui:projects.archived.hint"));
    }

    /// 列一批对话，并记成 `/use N` 的列表。`tail` 是每行尾巴取的字段。
    fn list_found(&mut self, heading: String, rows: &[Value], tail: &str, more: bool) {
        let t = self.theme;
        let mut lines = vec![view::heading_line(t, heading)];
        self.listed.clear();
        for (i, row) in rows.iter().enumerate() {
            let workspace = row
                .get(params::WORKSPACE_UUID)
                .and_then(Value::as_str)
                .and_then(|uuid| self.workspace_name(uuid));
            lines.push(view::thread_line(
                t,
                i,
                row,
                workspace.as_deref(),
                text(row, tail).to_owned(),
            ));
            self.listed.push(ThreadRef {
                id: text(row, params::ID).to_owned(),
                title: text(row, "title").to_owned(),
                workspace,
            });
        }
        if more {
            lines.push(view::hint_line(t, t!("tui:projects.search.more")));
        }
        self.push_lines(lines);
    }

    /// 参数里的对话：上次列表的序号或 `thread-` 开头的 id；`current` 时不写就是当前对话。
    fn thread_arg(&mut self, token: Option<&str>, current: bool) -> Option<String> {
        let found = match token {
            None if current => self.thread.as_ref().map(|t| t.id.clone()),
            None => None,
            Some(id) if id.starts_with(THREAD_ID_PREFIX) => Some(id.to_owned()),
            Some(token) => match split_target(token, self.listed.len()) {
                (Pick::Listed(i), _) => self.listed.get(i).map(|t| t.id.clone()),
                _ => None,
            },
        };
        if found.is_none() {
            self.flash(t!("tui:chat.noThread"));
        }
        found
    }

    /// `/archive [序号|id]`：归档一条对话（不写就是当前对话）。
    pub(super) fn archive_thread_command(&mut self, opts: &Opts) {
        let Some(id) = self.thread_arg(opts.word(0), true) else {
            return;
        };
        self.set_thread_archived(&id, true);
    }

    fn restore_thread(&mut self, opts: &Opts) {
        let Some(id) = self.thread_arg(opts.word(1), false) else {
            return;
        };
        self.set_thread_archived(&id, false);
    }

    fn set_thread_archived(&mut self, id: &str, archived: bool) {
        let params = json!({ (params::THREAD_IDS): [id], (params::ARCHIVED): archived });
        match self.call(methods::THREADS_ARCHIVE, params) {
            Ok(_) if archived => self.notice(t!("tui:projects.archived.done")),
            Ok(_) => self.notice(t!("tui:projects.archived.restored")),
            Err(error) => self.fail(&error),
        }
    }

    /// `/archived purge N [--confirm <标题>]`：彻底删除，第一次只看确认卡。
    fn purge_thread(&mut self, opts: &Opts) {
        let Some(token) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.purge"));
        };
        let Some(id) = self.thread_arg(Some(token), false) else {
            return;
        };
        let mut params = json!({ (params::THREAD_ID): id });
        if opts.has(FLAG_CONFIRM) {
            let Some(typed) = opts.value(FLAG_CONFIRM) else {
                return self.flash(t!("tui:projects.usage.purge"));
            };
            params[params::CONFIRM] = Value::Bool(true);
            params[params::CONFIRM_TEXT] = Value::from(typed);
        }
        match self.call(methods::THREADS_PURGE, params) {
            Ok(_) => {
                self.listed.retain(|t| t.id != id);
                self.notice(t!("tui:projects.archived.purged"));
            }
            Err(error) => {
                let again = format!(
                    "/{ARCHIVED_COMMAND} {SUB_PURGE} {token} {FLAG_CONFIRM} {}",
                    quoted(&confirm_text(&error))
                );
                self.ask_confirm(&error, &again);
            }
        }
    }
}
