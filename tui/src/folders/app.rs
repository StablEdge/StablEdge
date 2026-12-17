//! `/folders` 的执行：找项目、调桥、列分组、处理结果；以及 `/threads` 分段要的快照。

use ratatui::text::{Line, Span};
use serde_json::{json, Value};

use super::model::{self, Folder, Listed, Snapshot};
use super::sections::workspaces_of;
use super::{available, parse, Sub, ROOT_INDEX};
use crate::app::App;
use crate::i18n::t;
use crate::protocol::folders::fields::{FOLDER, FOLDER_ID, NAME, PINNED, THREAD_ID, WORKSPACE_ID};
use crate::protocol::folders::{methods, MAX_FOLDERS_PER_PROJECT};
use crate::theme::Tone;
use crate::threads_manage::Pick;
use crate::transcript::Block;

/// 要挪的对话：id、标题、所在项目名（直接给 id 时不知道项目，`Some(None)` 是确定不在项目里）。
struct Moving {
    id: String,
    title: String,
    project: Option<Option<String>>,
}

fn shown(title: &str) -> String {
    match title {
        "" => t("tui:chat.threads.untitled"),
        named => named.to_owned(),
    }
}

fn folder_name(reply: &Value, fallback: &str) -> String {
    reply
        .get(FOLDER)
        .and_then(|f| f.get(NAME))
        .and_then(Value::as_str)
        .unwrap_or(fallback)
        .to_owned()
}

impl App {
    /// `/folders`（`commands::run_command` 分派过来）。宿主没列能力时只提示升级。
    pub fn folders_command(&mut self, _name: &str, args: &str) {
        if !available() {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let sub = parse(args, self.listed.len());
        if !matches!(sub, Sub::Delete(_)) {
            model::clear_pending();
        }
        match sub {
            Sub::List(project) => self.folders_list(project),
            Sub::New { project, name } => self.folder_create(project, name),
            Sub::Rename { index, name } => {
                self.folder_update(index, json!({ NAME: name }), "tui:folders.renamed");
            }
            Sub::Pin { index, pinned } => {
                let done = if pinned {
                    "tui:folders.pin"
                } else {
                    "tui:folders.unpin"
                };
                self.folder_update(index, json!({ PINNED: pinned }), done);
            }
            Sub::Delete(index) => self.folder_delete(index),
            Sub::Move { thread, folder } => self.folder_move(thread, folder),
            Sub::Usage(key) => self.flash(t(key)),
        }
    }

    fn workspace_uuid(&self, name: &str) -> Option<String> {
        self.workspaces
            .iter()
            .find(|(_, known)| known == name)
            .map(|(uuid, _)| uuid.clone())
    }

    /// 命令指的项目：给了名字就是它，否则当前对话所在的项目。返回 `(uuid, 名字)`。
    fn folder_project(&mut self, named: Option<&str>) -> Option<(String, String)> {
        let current = self.thread.as_ref().and_then(|t| t.workspace.clone());
        let Some(name) = named.map(str::to_owned).or(current) else {
            self.flash(t("tui:folders.noProject"));
            return None;
        };
        if self.workspace_uuid(&name).is_none() {
            self.refresh_workspaces();
        }
        let found = self.workspace_uuid(&name).map(|uuid| (uuid, name.clone()));
        if found.is_none() {
            self.flash(t!("tui:folders.unknownProject", name = name));
        }
        found
    }

    fn fetch_snapshot(&mut self, workspace_id: &str) -> Result<Snapshot, crate::msg::RemoteError> {
        self.call(methods::FOLDERS_LIST, json!({ WORKSPACE_ID: workspace_id }))
            .map(|reply| Snapshot::parse(&reply))
    }

    /// `/threads` 分段要的快照：列表里每个项目一份；宿主没这项能力、或某个项目拉不到时就少那份。
    pub(crate) fn folder_snapshots(&mut self, rows: &[Value]) -> Vec<Snapshot> {
        if !available() {
            return Vec::new();
        }
        workspaces_of(rows)
            .iter()
            .filter_map(|id| self.fetch_snapshot(id).ok())
            .collect()
    }

    fn folders_list(&mut self, named: Option<&str>) {
        let Some((workspace_id, project)) = self.folder_project(named) else {
            return;
        };
        match self.fetch_snapshot(&workspace_id) {
            Ok(snapshot) => self.show_folders(&project, &snapshot),
            Err(error) => self.fail(&error),
        }
    }

    fn show_folders(&mut self, project: &str, snapshot: &Snapshot) {
        model::remember(Listed {
            workspace_id: snapshot.workspace_id.clone(),
            project: project.to_owned(),
            folders: snapshot.folders.clone(),
            stale: false,
        });
        if snapshot.folders.is_empty() {
            self.notice(t!("tui:folders.empty", project = project));
            return self.notice(t("tui:folders.usage"));
        }
        let theme = self.theme;
        let count = snapshot.folders.len();
        let max = MAX_FOLDERS_PER_PROJECT;
        let title = t!(
            "tui:folders.title",
            count = count,
            max = max,
            project = project
        );
        let mut lines = vec![Line::from(Span::styled(title, theme.bold(Tone::Strong)))];
        for (i, folder) in snapshot.folders.iter().enumerate() {
            let mut spans = vec![
                Span::styled(format!("{:>3}  ", i + 1), theme.fg(Tone::Accent)),
                Span::styled(folder.name.clone(), theme.fg(Tone::Strong)),
            ];
            if folder.pinned {
                let mark = format!(" {}", t("tui:folders.pinnedMark"));
                spans.push(Span::styled(mark, theme.fg(Tone::Accent)));
            }
            let threads = t!("tui:folders.threads", count = snapshot.count(&folder.id));
            spans.push(Span::styled(format!("  {threads}"), theme.fg(Tone::Subtle)));
            lines.push(Line::from(spans));
        }
        lines.push(Line::from(Span::styled(
            t("tui:folders.usage"),
            theme.fg(Tone::Subtle),
        )));
        self.transcript.push(Block::Lines(lines));
    }

    /// 改完重列一遍，序号跟着新的顺序走。
    fn relist(&mut self, workspace_id: &str, project: &str) {
        match self.fetch_snapshot(workspace_id) {
            Ok(snapshot) => self.show_folders(project, &snapshot),
            Err(error) => self.fail(&error),
        }
    }

    fn folder_create(&mut self, named: Option<&str>, name: &str) {
        let Some((workspace_id, project)) = self.folder_project(named) else {
            return;
        };
        let params = json!({ WORKSPACE_ID: workspace_id, NAME: name });
        match self.call(methods::FOLDERS_CREATE, params) {
            Ok(reply) => {
                let name = folder_name(&reply, name);
                self.notice(t!("tui:folders.created", name = name, project = project));
                self.relist(&workspace_id, &project);
            }
            Err(error) => self.fail(&error),
        }
    }

    /// 上次列出的第 `index` 个分组（从 1 数）。列表过期时先跟宿主核对：那个位置还是同一个分组就照用，
    /// 否则换成新列表、请用户看了再说。
    fn listed_folder(&mut self, index: usize) -> Option<(Listed, Folder)> {
        let Some(mut listed) = model::listed() else {
            self.flash(t("tui:folders.pickFolder"));
            return None;
        };
        let at = |folders: &[Folder]| index.checked_sub(1).and_then(|i| folders.get(i)).cloned();
        let Some(folder) = at(&listed.folders) else {
            self.flash(t!("tui:folders.badIndex", max = listed.folders.len()));
            return None;
        };
        if listed.stale {
            let fresh = match self.fetch_snapshot(&listed.workspace_id) {
                Ok(fresh) => fresh,
                Err(error) => {
                    self.fail(&error);
                    return None;
                }
            };
            if at(&fresh.folders).is_none_or(|f| f.id != folder.id) {
                self.warn(t("tui:folders.stale"));
                self.show_folders(&listed.project, &fresh);
                return None;
            }
            listed.folders = fresh.folders;
            listed.stale = false;
            model::remember(listed.clone());
        }
        Some((listed, folder))
    }

    fn folder_update(&mut self, index: usize, mut patch: Value, done_key: &str) {
        let Some((listed, folder)) = self.listed_folder(index) else {
            return;
        };
        patch[FOLDER_ID] = Value::from(folder.id.clone());
        match self.call(methods::FOLDERS_UPDATE, patch) {
            Ok(reply) => {
                let name = folder_name(&reply, &folder.name);
                self.notice(t!(done_key, name = name, old = folder.name));
                self.relist(&listed.workspace_id, &listed.project);
            }
            Err(error) => self.fail(&error),
        }
    }

    fn folder_delete(&mut self, index: usize) {
        let Some((listed, folder)) = self.listed_folder(index) else {
            return;
        };
        if !model::confirm_delete(&folder.id) {
            return self.warn(t!(
                "tui:folders.delete.confirm",
                name = folder.name,
                index = index
            ));
        }
        match self.call(methods::FOLDERS_DELETE, json!({ FOLDER_ID: folder.id })) {
            Ok(_) => {
                self.notice(t!("tui:folders.deleted", name = folder.name));
                self.relist(&listed.workspace_id, &listed.project);
            }
            Err(error) => self.fail(&error),
        }
    }

    fn moving(&self, pick: Pick<'_>) -> Option<Moving> {
        let known = |id: &str, title: &str, project: &Option<String>| Moving {
            id: id.to_owned(),
            title: title.to_owned(),
            project: Some(project.clone()),
        };
        match pick {
            Pick::Current => self
                .thread
                .as_ref()
                .map(|t| known(&t.id, &t.title, &t.workspace)),
            Pick::Listed(i) => self
                .listed
                .get(i)
                .map(|t| known(&t.id, &t.title, &t.workspace)),
            Pick::Id(id) => Some(Moving {
                id: id.to_owned(),
                title: String::new(),
                project: None,
            }),
        }
    }

    fn folder_move(&mut self, pick: Pick<'_>, folder: usize) {
        let Some(thread) = self.moving(pick) else {
            return self.flash(t("tui:chat.noThread"));
        };
        if thread.project == Some(None) {
            return self.flash(t("tui:folders.error.notInProject"));
        }
        let target = if folder == ROOT_INDEX {
            None
        } else {
            match self.listed_folder(folder) {
                Some((_, found)) => Some(found),
                None => return,
            }
        };
        let params = json!({
            THREAD_ID: thread.id,
            FOLDER_ID: target.as_ref().map(|f| f.id.clone()),
        });
        match self.call(methods::CONVERSATION_MOVE, params) {
            Ok(_) => {
                let title = shown(&thread.title);
                let done = match target {
                    Some(found) => t!("tui:folders.moved", title = title, name = found.name),
                    None => t!("tui:folders.move.root", title = title),
                };
                self.notice(done);
            }
            Err(error) => self.fail(&error),
        }
    }
}
