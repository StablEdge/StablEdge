//! `/project …`（N3）：列出、改名、置顶、归档 / 恢复、删除、排序、重定位、登记远程项目；联调组在 `composite.rs`。

use serde_json::{json, Value};

use super::args::{quoted, text, Opts, FLAG_CONFIRM, FLAG_NAME, FLAG_RESTORE_ARCHIVED};
use super::{confirm_text, relocate_available, remote_available, view, PROJECT_COMMAND};
use crate::app::App;
use crate::protocol::projects::{fields, methods, params, plan};

/// `/project` 的子命令。
const SUB_LIST: &str = "list";
const SUB_RENAME: &str = "rename";
const SUB_PIN: &str = "pin";
const SUB_UNPIN: &str = "unpin";
const SUB_ARCHIVE: &str = "archive";
const SUB_RESTORE: &str = "restore";
const SUB_DELETE: &str = "delete";
const SUB_ORDER: &str = "order";
const SUB_RELOCATE: &str = "relocate";
const SUB_REMOTE: &str = "remote";
pub(super) const SUB_CONVERT: &str = "convert";
pub(super) const SUB_GROUP: &str = "group";
pub(super) const SUB_MEMBERS: &str = "members";

impl App {
    pub(super) fn project_command(&mut self, opts: &Opts) {
        match opts.word(0).unwrap_or(SUB_LIST) {
            SUB_LIST => self.list_projects(),
            SUB_RENAME => self.rename_project(opts),
            SUB_PIN => self.pin_project(opts, true),
            SUB_UNPIN => self.pin_project(opts, false),
            SUB_ARCHIVE => self.archive_project(opts, true),
            SUB_RESTORE => self.archive_project(opts, false),
            SUB_DELETE => self.delete_project(opts),
            SUB_ORDER => self.order_projects(opts),
            SUB_CONVERT => self.convert_project(opts),
            SUB_GROUP => self.create_group(opts),
            SUB_MEMBERS => self.members_command(opts),
            SUB_RELOCATE if relocate_available() => self.relocate_project(opts),
            SUB_REMOTE if remote_available() => self.register_remote(opts),
            SUB_RELOCATE | SUB_REMOTE => self.flash(t!("tui:threads.needUpgrade")),
            _ => self.flash(t!("tui:projects.usage.project")),
        }
    }

    fn list_projects(&mut self) {
        let Some(rows) = self.project_rows() else {
            return;
        };
        let lines = view::project_lines(self.theme, &rows);
        self.push_lines(lines);
    }

    /// 第二个词指的项目；没写就提示用法。
    fn second_project(&mut self, opts: &Opts) -> Option<Value> {
        let Some(token) = opts.word(1) else {
            self.flash(t!("tui:projects.usage.project"));
            return None;
        };
        self.project_ref(token)
    }

    /// 写成功之后：重拉项目表（状态栏、对话列表里的项目名跟着变），再说一句。
    pub(super) fn project_done(&mut self, text: String) {
        self.refresh_workspaces();
        self.notice(text);
    }

    fn rename_project(&mut self, opts: &Opts) {
        let name = opts.rest(2);
        if name.is_empty() {
            return self.flash(t!("tui:projects.usage.rename"));
        }
        let Some(row) = self.second_project(opts) else {
            return;
        };
        let params = json!({ (params::UUID): text(&row, params::UUID), (params::NAME): name });
        match self.call(methods::WORKSPACES_RENAME, params) {
            Ok(_) => self.project_done(t!("tui:projects.renamed", name = name)),
            Err(error) => self.fail(&error),
        }
    }

    fn pin_project(&mut self, opts: &Opts, pinned: bool) {
        let Some(row) = self.second_project(opts) else {
            return;
        };
        let name = text(&row, params::NAME);
        let params = json!({ (params::UUID): text(&row, params::UUID), (params::PINNED): pinned });
        let done = if pinned {
            t!("tui:projects.pinned", name = name)
        } else {
            t!("tui:projects.unpinned", name = name)
        };
        match self.call(methods::WORKSPACES_PIN, params) {
            Ok(_) => self.project_done(done),
            Err(error) => self.fail(&error),
        }
    }

    fn archive_project(&mut self, opts: &Opts, archived: bool) {
        let Some(row) = self.second_project(opts) else {
            return;
        };
        let name = text(&row, params::NAME);
        let params =
            json!({ (params::UUID): text(&row, params::UUID), (params::ARCHIVED): archived });
        let done = if archived {
            t!("tui:projects.archivedProject", name = name)
        } else {
            t!("tui:projects.restoredProject", name = name)
        };
        match self.call(methods::WORKSPACES_ARCHIVE, params) {
            Ok(_) => self.project_done(done),
            Err(error) => self.fail(&error),
        }
    }

    /// 终端当前所在的项目：当前对话的项目名就是要删的那个时直接用它的 uuid（项目表里没有的已归档项目也拦得住）。
    fn current_workspace_for(&self, uuid: &str, name: &str) -> Option<String> {
        let current = self.thread.as_ref()?.workspace.as_deref()?;
        if current == name {
            return Some(uuid.to_owned());
        }
        self.workspaces
            .iter()
            .find(|(_, known)| known == current)
            .map(|(known, _)| known.clone())
    }

    /// `/project delete <项目> [--confirm <项目名>]`：只从 StablEdge 移除、删掉名下对话，本机目录保留。
    fn delete_project(&mut self, opts: &Opts) {
        let Some(row) = self.second_project(opts) else {
            return;
        };
        let (uuid, name) = (text(&row, params::UUID), text(&row, params::NAME));
        let mut params = json!({ (params::UUID): uuid });
        if let Some(current) = self.current_workspace_for(uuid, name) {
            params[params::CURRENT_WORKSPACE_UUID] = Value::from(current);
        }
        if opts.has(FLAG_CONFIRM) {
            let Some(typed) = opts.value(FLAG_CONFIRM) else {
                return self.flash(t!("tui:projects.usage.delete"));
            };
            params[params::CONFIRM] = Value::Bool(true);
            params[params::CONFIRM_TEXT] = Value::from(typed);
        }
        match self.call(methods::WORKSPACES_DELETE, params) {
            Ok(done) => {
                let count = done
                    .get("thread_count")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                self.project_done(t!("tui:projects.deleted", name = name, count = count));
            }
            Err(error) => {
                let again = format!(
                    "/{PROJECT_COMMAND} {SUB_DELETE} {} {FLAG_CONFIRM} {}",
                    quoted(opts.word(1).unwrap_or_default()),
                    quoted(&confirm_text(&error))
                );
                self.ask_confirm(&error, &again);
            }
        }
    }

    /// `/project order <项目> …`：写到的排在最前，其余没归档的照原顺序跟在后面。
    fn order_projects(&mut self, opts: &Opts) {
        let Some(rows) = self.project_rows() else {
            return;
        };
        let wanted = opts.words.get(1..).unwrap_or_default();
        if wanted.is_empty() {
            return self.flash(t!("tui:projects.usage.order"));
        }
        let mut uuids: Vec<String> = Vec::new();
        for token in wanted {
            let Some(row) = super::args::pick(&rows, token, params::UUID) else {
                return self.flash(t!("tui:projects.notFound", name = token));
            };
            uuids.push(text(row, params::UUID).to_owned());
        }
        let rest = rows
            .iter()
            .filter(|row| row.get("archived_at").is_none_or(Value::is_null))
            .map(|row| text(row, params::UUID).to_owned())
            .filter(|uuid| !uuids.contains(uuid))
            .collect::<Vec<_>>();
        uuids.extend(rest);
        match self.call(methods::WORKSPACES_ORDER, json!({ (params::UUIDS): uuids })) {
            Ok(_) => self.project_done(t!("tui:projects.ordered")),
            Err(error) => self.fail(&error),
        }
    }

    /// `/project relocate <项目> <新目录> [--confirm] [--restore-archived]`：每次都先预览；带 `--confirm` 才落地。
    fn relocate_project(&mut self, opts: &Opts) {
        let path = opts.rest(2);
        if path.is_empty() {
            return self.flash(t!("tui:projects.usage.relocate"));
        }
        let Some(row) = self.second_project(opts) else {
            return;
        };
        let params = json!({ (params::UUID): text(&row, params::UUID), (params::PATH): path });
        let preview = match self.call(methods::WORKSPACES_RELOCATE_PREVIEW, params) {
            Ok(preview) => preview,
            Err(error) => return self.fail(&error),
        };
        let plan_value = preview.get(fields::PLAN).cloned().unwrap_or(Value::Null);
        let lines = view::plan_lines(self.theme, &plan_value);
        self.push_lines(lines);
        let mut params = json!({ (params::PLAN): plan_value });
        if opts.has(FLAG_CONFIRM) {
            params[params::CONFIRM] = Value::Bool(true);
            params[params::RESTORE_ARCHIVED] = Value::Bool(opts.has(FLAG_RESTORE_ARCHIVED));
        }
        match self.call(methods::WORKSPACES_RELOCATE, params) {
            Ok(done) => {
                let count = done.get(plan::THREADS_AFTER).and_then(Value::as_u64);
                self.project_done(t!("tui:projects.relocated", count = count.unwrap_or(0)));
            }
            Err(error) => {
                let again = format!(
                    "/{PROJECT_COMMAND} {SUB_RELOCATE} {} {} {FLAG_CONFIRM}",
                    quoted(opts.word(1).unwrap_or_default()),
                    quoted(&path)
                );
                self.ask_confirm(&error, &again);
            }
        }
    }

    /// `/project remote <主机> <远端目录> [--name <项目名>]`：登记 SSH 远程项目（成功后它是当前项目）。
    fn register_remote(&mut self, opts: &Opts) {
        let (Some(host), Some(remote_path)) = (opts.word(1), opts.word(2)) else {
            return self.flash(t!("tui:projects.usage.remote"));
        };
        let Some(host) = self.host_ref(host) else {
            return;
        };
        let mut params = json!({
            (params::PROFILE_ID): text(&host, params::ID),
            (params::REMOTE_PATH): remote_path,
        });
        if let Some(name) = opts.value(FLAG_NAME) {
            params[params::NAME] = Value::from(name);
        }
        match self.call(methods::WORKSPACES_REGISTER_REMOTE, params) {
            Ok(row) => {
                let name = text(&row, params::NAME);
                self.project_done(t!("tui:projects.remoteRegistered", name = name));
            }
            Err(error) => self.fail(&error),
        }
    }
}
