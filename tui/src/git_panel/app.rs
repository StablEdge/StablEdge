//! 两块面板的接线：命令打开面板、拉数据、按键的结果 → 宿主 `git.*` / `subagent.*`、推送来了重拉。
//! 调宿主的时候面板已从 `overlay` 里取出，调完放回去（同 `sync_panels::app`）。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::branches::Worker;
use super::{
    params, Action, BranchesPanel, Call, GitOverlay, GitPanel, GitSetup, Then, BRANCHES_COMMAND,
    GIT_COMMAND,
};
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::protocol::git::{codes, fields, methods};
use crate::protocol::host_info::{
    GIT_MERGE, GIT_WORKTREE, GIT_WRITE, SUBAGENT_BRANCHES, SUBAGENT_REPORT_SAVE,
};
use crate::transcript::Block;

impl App {
    /// 命令表的入口（命令表已按能力位过滤；宿主中途变了由打开时提示不可用）。
    pub fn git_command(&mut self, name: &str, _args: &str) {
        match name {
            GIT_COMMAND => self.git_open(),
            BRANCHES_COMMAND => self.branches_open(),
            _ => {}
        }
    }

    /// 当前对话所在项目的 uuid（项目表里同名的只有一个时）；拿不准就不给，宿主按记住的当前项目算。
    fn git_workspace(&self) -> Option<String> {
        let name = self.thread.as_ref()?.workspace.as_ref()?;
        let mut hits = self.workspaces.iter().filter(|(_, n)| n == name);
        let (uuid, _) = hits.next()?;
        hits.next().is_none().then(|| uuid.clone())
    }

    /// `/git`：先问宿主这个项目允许哪些根，第一个就是要看的仓库。
    pub fn git_open(&mut self) {
        if !self.host.lists(GIT_WRITE) {
            return self.flash(t("tui:git.unavailable"));
        }
        let workspace = self.git_workspace();
        let mut query = json!({});
        if let Some(uuid) = &workspace {
            query[fields::WORKSPACE] = Value::from(uuid.as_str());
        }
        let roots = match self.call(methods::ROOTS, query) {
            Ok(reply) => params::strings(&reply[fields::ROOTS]),
            // 宿主算不出本机根和「根表为空」是一回事，提示同一句。
            Err(error) if error.code == codes::GIT_ROOT_UNRESOLVED => Vec::new(),
            Err(error) => return self.flash(error.to_string()),
        };
        if roots.is_empty() {
            return self.flash(t("tui:bridge.gitRootUnresolved"));
        }
        let setup = GitSetup {
            roots,
            workspace,
            thread_id: self.thread.as_ref().map(|thread| thread.id.clone()),
            model: self.model.clone().unwrap_or_default(),
            merge_on: self.host.lists(GIT_MERGE),
            worktree_on: self.host.lists(GIT_WORKTREE),
        };
        self.open_git(GitOverlay::Repo(Box::new(GitPanel::new(setup))));
    }

    /// `/branches`：当前对话的子代理分支；报告页列对话流里已经跑完的子代理。
    pub fn branches_open(&mut self) {
        if !self.host.lists(SUBAGENT_BRANCHES) {
            return self.flash(t("tui:subagentBranches.unavailable"));
        }
        let Some(thread_id) = self.thread.as_ref().map(|thread| thread.id.clone()) else {
            return self.flash(t("tui:subagentBranches.noThread"));
        };
        let workers = finished_workers(&self.transcript.blocks);
        let report_on = self.host.lists(SUBAGENT_REPORT_SAVE);
        let panel = BranchesPanel::new(thread_id, workers, report_on);
        self.open_git(GitOverlay::Branches(Box::new(panel)));
    }

    /// 先拉一次数据再开（拉失败也开，出错说明写在面板顶上）。
    fn open_git(&mut self, mut panel: GitOverlay) {
        self.load_git(&mut panel);
        self.overlay = Some(Overlay::Git(Box::new(panel)));
    }

    /// 面板开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(crate) fn git_key(&mut self, mut panel: Box<GitOverlay>, key: KeyEvent) {
        match panel.key(key.code) {
            Action::Stay => {}
            Action::Close => return,
            Action::Reload => self.load_git(&mut panel),
            Action::Call(call) => {
                if self.run_git_call(&mut panel, call) {
                    return;
                }
            }
        }
        self.overlay = Some(Overlay::Git(panel));
    }

    fn load_git(&mut self, panel: &mut GitOverlay) {
        for load in panel.loads() {
            let result = self
                .call(load.method, load.params)
                .map_err(|error| error.to_string());
            panel.fill(load.slot, result);
        }
    }

    /// 发一次调用；返回 `true` 是面板该关了（「让 Agent 处理」把消息放进了输入框）。
    fn run_git_call(&mut self, panel: &mut GitOverlay, call: Call) -> bool {
        let retry = call.clone();
        let Call {
            method,
            params,
            done,
            then,
        } = call;
        match self.call(method, params) {
            Ok(result) if then == Then::Compose => {
                self.editor.set_text(&params::assist_message(&result));
                self.flash(t(done));
                return true;
            }
            Ok(result) => {
                let said = panel.accept(method, then, &result);
                if then == Then::Reload {
                    self.load_git(panel);
                }
                self.flash(said.unwrap_or_else(|| t(done)));
            }
            Err(error) if error.code == codes::WORKSPACE_ACTIVE => {
                panel.occupied(retry, &error.extra[fields::UNITS]);
            }
            Err(error) => self.flash(error.to_string()),
        }
        false
    }

    /// `git.repo_changed` / `subagent.branches_changed`：开着的面板看的正是它就重拉。
    pub(crate) fn on_git_event(&mut self, name: &str, data: &Value) {
        let watching =
            matches!(&self.overlay, Some(Overlay::Git(panel)) if panel.watches(name, data));
        if !watching {
            return;
        }
        if let Some(Overlay::Git(mut panel)) = self.overlay.take() {
            self.load_git(&mut panel);
            self.overlay = Some(Overlay::Git(panel));
        }
    }
}

/// 对话流里已经跑完、成功了的子代理（新的在前）。
fn finished_workers(blocks: &[Block]) -> Vec<Worker> {
    blocks
        .iter()
        .rev()
        .filter_map(|block| match block {
            Block::Subagent {
                id,
                name,
                task,
                outcome: Some((true, _)),
                ..
            } => Some(Worker {
                id: id.clone(),
                name: name.clone(),
                task: task.clone(),
            }),
            _ => None,
        })
        .collect()
}
