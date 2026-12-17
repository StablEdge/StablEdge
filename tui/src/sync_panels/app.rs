//! 三块面板的接线：命令打开面板、拉数据、按键的结果 → 宿主 `issue_sync.*` / `intake.*` /
//! `ext_source.*` / `secret_env.group.*` / `schedules.*` / `task.*`。状态在 [`super::SyncOverlay`]。
//!
//! 宿主不推本族的事件：写成功后一律重拉。调宿主的时候面板已从 `overlay` 里取出，调完放回去。
//! `/settings <组>` 例外：宿主推 `settings_changed`（[`App::on_settings_changed`]），长文字走外部编辑器。

use crossterm::event::KeyEvent;
use serde_json::Value;

use super::schedule::SchedulePanel;
use super::secret_groups::SecretGroupsPanel;
use super::sync_panel::SyncPanel;
use super::tasks::TasksPanel;
use super::{Action, Request, SyncOverlay, TextEdit, Then};
use crate::app::{App, Overlay};
use crate::external_editor::{EditOutcome, UNCHANGED_KEY};
use crate::i18n::t;
use crate::protocol::host_info::{
    INTAKE_MANAGE, ISSUE_SYNC_MANAGE, SCHEDULES_MANAGE, SECRET_ENV_GROUPS, SETTINGS_WRITE,
    TASK_RUN_HEADLESS,
};
use crate::protocol::settings_write::fields;
use crate::settings_edit::{Section, SettingsPanel};

impl App {
    /// `/sync`：宿主有任务同步或接单任一项就开（只列有的页签）。
    pub fn sync_open(&mut self) {
        let issue = self.host.has(ISSUE_SYNC_MANAGE);
        let intake = self.host.has(INTAKE_MANAGE);
        match SyncPanel::new(issue, intake) {
            Some(panel) => self.open_sync_panel(SyncOverlay::Sync(Box::new(panel))),
            None => self.flash(t("tui:sync.unavailable")),
        }
    }

    /// `/schedule`：在对话里打开时先看这个对话的定时，Tab 换到全部。
    pub fn schedule_open(&mut self) {
        if !self.host.has(SCHEDULES_MANAGE) {
            return self.flash(t("tui:schedule.unavailable"));
        }
        let thread_id = self.thread.as_ref().map(|thread| thread.id.clone());
        self.open_sync_panel(SyncOverlay::Schedule(SchedulePanel::new(thread_id)));
    }

    /// `/secret-groups`。
    pub fn secret_groups_open(&mut self) {
        if !self.host.has(SECRET_ENV_GROUPS) {
            return self.flash(t("tui:secret.group.unavailable"));
        }
        self.open_sync_panel(SyncOverlay::SecretGroups(SecretGroupsPanel::new()));
    }

    /// `/tasks`：宿主报了 `task.run.headless` 才开（命令总是列出，老宿主只提示）。
    pub fn tasks_open(&mut self) {
        if !self.host.has(TASK_RUN_HEADLESS) {
            return self.flash(t("tui:tasks.unavailable"));
        }
        self.open_sync_panel(SyncOverlay::Tasks(TasksPanel::new()));
    }

    /// 宿主列了总开关 `settings.write` 和这一组 `settings.write.<组>` 才算能改（老宿主一律只读）。
    pub(crate) fn settings_writable(&self, section: Section) -> bool {
        self.host.lists(SETTINGS_WRITE) && self.host.lists(section.capability())
    }

    /// `/settings <组>`：能改就开这一组的面板。
    pub fn settings_edit_open(&mut self, section: Section) {
        if !self.settings_writable(section) {
            return self.flash(t("tui:settingsEdit.unavailable"));
        }
        let thread_id = self.thread.as_ref().map(|thread| thread.id.clone());
        let panel = SettingsPanel::new(section).with_thread(thread_id);
        self.open_sync_panel(SyncOverlay::Settings(Box::new(panel)));
    }

    /// 宿主推了 `settings_changed`：开着的正是这一组、又没在输入就重拉（载荷不带值）。
    pub(crate) fn on_settings_changed(&mut self, data: &Value) {
        let section = data[fields::SECTION].as_str().unwrap_or_default();
        let reload = match &mut self.overlay {
            Some(Overlay::SyncPanels(panel)) => panel.settings_changed(section),
            _ => false,
        };
        if !reload {
            return;
        }
        if let Some(Overlay::SyncPanels(mut panel)) = self.overlay.take() {
            self.load_sync_panel(&mut panel);
            self.overlay = Some(Overlay::SyncPanels(panel));
        }
    }

    /// 先拉一次数据再开（拉失败也开，出错说明写在面板顶上）。支 7b 的面板和 `/quota`、`/kb` 也走这里。
    pub(crate) fn open_sync_panel(&mut self, mut panel: SyncOverlay) {
        self.load_sync_panel(&mut panel);
        self.overlay = Some(Overlay::SyncPanels(Box::new(panel)));
    }

    /// 面板开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(crate) fn sync_panels_key(&mut self, mut panel: Box<SyncOverlay>, key: KeyEvent) {
        let action = panel.key(key.code);
        if self.sync_panels_act(&mut panel, action) {
            self.overlay = Some(Overlay::SyncPanels(panel));
        }
    }

    /// 按键的结果；回 `false` 是关掉面板。
    fn sync_panels_act(&mut self, panel: &mut SyncOverlay, action: Action) -> bool {
        match action {
            Action::Stay => {}
            Action::Close => return false,
            Action::Reload => self.load_sync_panel(panel),
            Action::Call(request) => self.run_sync_request(panel, request),
            Action::Edit(edit) => {
                let next = self.run_text_edit(panel, edit);
                return self.sync_panels_act(panel, next);
            }
            #[cfg(not(feature = "me"))]
            Action::Relogin(hint) => {
                self.relogin_after_join(hint);
                return false;
            }
        }
        true
    }

    /// 起外部编辑器：改了就交回面板（它再决定发什么），没改、出错只提示一句。
    fn run_text_edit(&mut self, panel: &mut SyncOverlay, edit: TextEdit) -> Action {
        match self.edit_text(&edit.initial, edit.extension) {
            Ok(EditOutcome::Changed(text)) => panel.edited(Some(text)),
            Ok(EditOutcome::Unchanged) => {
                self.flash(t(UNCHANGED_KEY));
                panel.edited(None)
            }
            Err(error) => {
                self.flash(error.message());
                panel.edited(None)
            }
        }
    }

    pub(crate) fn load_sync_panel(&mut self, panel: &mut SyncOverlay) {
        for load in panel.loads() {
            let result = self
                .call(load.method, load.params)
                .map_err(|error| error.to_string());
            panel.fill(load.slot, result);
        }
    }

    /// 发一次写操作：成功按 `then` 收尾并提示，失败把宿主的说明（含确认码、服务层码的文案）提示出来。
    fn run_sync_request(&mut self, panel: &mut SyncOverlay, request: Request) {
        let Request {
            method,
            params,
            done,
            then,
        } = request;
        match self.call(method, params) {
            Ok(result) => {
                let said = panel.accept(&then, &result);
                if then == Then::Reload {
                    self.load_sync_panel(panel);
                }
                // 取目标、取工作项类型成功只是打开选择，`Quiet` 的结果写在面板上，都不提示。
                if then.silent() {
                    if let Some(text) = said {
                        self.flash(text);
                    }
                    return;
                }
                self.flash(said.unwrap_or_else(|| t(done)));
            }
            // 设置面板把错误写在自己顶上（`refuse`），不再提示。
            Err(error) if panel.refuse(&error) => {}
            // 面板要先重拉再换一句话的（问题版本对不上）照做，其余照原样提示。
            Err(error) => match panel.reject(&error) {
                Some(text) => {
                    self.load_sync_panel(panel);
                    self.flash(text);
                }
                None => self.flash(error.to_string()),
            },
        }
    }
}
