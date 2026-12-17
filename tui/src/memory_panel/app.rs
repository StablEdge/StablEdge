//! 四块面板的接线：命令打开面板、拉数据、按键的结果 → 宿主 `memory.*` / `thread_memory.*` /
//! `project_rules.*` / `sandbox_network.*`。状态在 [`super::MemoryOverlay`]。
//!
//! 调宿主的时候面板已从 `overlay` 里取出，调完放回去；等应答时收到的推送因此不会让它重拉两次。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::{editor, Action, MemoryOverlay, RuleTarget, MEMORY, RULES, SANDBOX_NET, THREAD_ARG};
use super::{MemoryPanel, RulesPanel, SandboxPanel, ThreadPanel};
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::protocol::memory::{capabilities, codes, fields as f, methods as m};
use crate::sync_panels::{s, Request};

impl App {
    /// 跑本组的一条命令（命令表已按能力过滤；宿主中途变了由这里提示不可用）。
    pub fn memory_command(&mut self, name: &str, args: &str) {
        let args = args.trim();
        match name {
            MEMORY if args == THREAD_ARG => self.thread_memory_open(),
            MEMORY => self.memory_open(),
            RULES => self.rules_open(args),
            SANDBOX_NET => self.sandbox_net_open(),
            _ => {}
        }
    }

    /// `/memory`：在项目对话里打开时多一个「本项目」范围，新建落到那个项目。
    fn memory_open(&mut self) {
        if !self.host.lists(capabilities::MEMORY) {
            return self.flash(t("tui:memory.unavailable"));
        }
        let project = self.current_project();
        let panel = MemoryPanel::new(project, self.workspaces.clone());
        self.open_memory_panel(MemoryOverlay::Memory(panel));
    }

    /// `/memory thread`：当前对话的会话级记忆。
    fn thread_memory_open(&mut self) {
        if !self.host.lists(capabilities::MEMORY) {
            return self.flash(t("tui:memory.unavailable"));
        }
        let Some(thread) = &self.thread else {
            return self.flash(t("tui:memory.noThread"));
        };
        let panel = ThreadPanel::new(thread.id.clone());
        self.open_memory_panel(MemoryOverlay::Thread(panel));
    }

    /// `/rules [项目名]`：不给项目名时用当前对话所在的项目。
    fn rules_open(&mut self, args: &str) {
        if !self.host.lists(capabilities::PROJECT_RULES) {
            return self.flash(t("tui:rules.unavailable"));
        }
        let project = if args.is_empty() {
            self.current_project()
        } else {
            self.project_named(args)
        };
        let Some((uuid, name)) = project else {
            return self.flash(t("tui:rules.noProject"));
        };
        self.open_memory_panel(MemoryOverlay::Rules(RulesPanel::new(uuid, name)));
    }

    /// `/sandbox-net`。
    fn sandbox_net_open(&mut self) {
        if !self.host.lists(capabilities::SANDBOX_NETWORK) {
            return self.flash(t("tui:sandboxNet.unavailable"));
        }
        self.open_memory_panel(MemoryOverlay::Sandbox(SandboxPanel::new()));
    }

    /// 当前对话所在的项目（uuid、名字）。对话只记了项目名：重名时认不出，当没有。
    fn current_project(&self) -> Option<(String, String)> {
        let name = self.thread.as_ref()?.workspace.as_deref()?;
        self.project_named(name)
    }

    /// 按项目名（或 uuid）找项目；名字对上不止一个时不猜。
    fn project_named(&self, wanted: &str) -> Option<(String, String)> {
        if let Some(hit) = self.workspaces.iter().find(|(uuid, _)| uuid == wanted) {
            return Some(hit.clone());
        }
        let mut hits = self.workspaces.iter().filter(|(_, name)| name == wanted);
        match (hits.next(), hits.next()) {
            (Some(hit), None) => Some(hit.clone()),
            _ => None,
        }
    }

    /// 先拉一次数据再开（拉失败也开，出错说明写在面板顶上）。
    fn open_memory_panel(&mut self, mut panel: MemoryOverlay) {
        self.load_memory_panel(&mut panel);
        self.overlay = Some(Overlay::Memory(Box::new(panel)));
    }

    /// 面板开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(crate) fn memory_panel_key(&mut self, mut panel: Box<MemoryOverlay>, key: KeyEvent) {
        match panel.key(key.code) {
            Action::Stay => {}
            Action::Close => return,
            Action::Reload => self.load_memory_panel(&mut panel),
            Action::Call(request) => self.run_memory_request(&mut panel, request),
            Action::EditRule(target) => {
                self.edit_rule(target);
                self.load_memory_panel(&mut panel);
            }
            Action::Flash(text) => self.flash(text),
        }
        self.overlay = Some(Overlay::Memory(panel));
    }

    fn load_memory_panel(&mut self, panel: &mut MemoryOverlay) {
        let (method, params) = panel.load();
        let result = self.call(method, params).map_err(|error| error.to_string());
        panel.fill(result);
    }

    /// 发一次写操作：成功提示并重拉；记忆在别处刚改过时提示后重拉，让用户在新内容上再改；
    /// 沙箱联网回「本平台不支持」时也重拉，面板改成只显示不支持。
    fn run_memory_request(&mut self, panel: &mut MemoryOverlay, request: Request) {
        match self.call(request.method, request.params) {
            Ok(_) => self.flash(t(request.done)),
            Err(error) if error.code == codes::MEMORY_REVISION_CONFLICT => {
                self.flash(t("tui:memory.conflict"));
            }
            Err(error) if error.code == codes::SANDBOX_NETWORK_UNSUPPORTED => {
                self.flash(error.to_string());
            }
            Err(error) => return self.flash(error.to_string()),
        }
        self.load_memory_panel(panel);
    }

    /// 读出规则全文 → 外部编辑器 → 改了就带读取时的哈希写回（新文件带 `null`）。
    /// 读写之间文件被别处改过时宿主回 `PROJECT_RULES_CONFLICT`：提示重新打开，不覆盖。
    fn edit_rule(&mut self, target: RuleTarget) {
        let mut params = json!({
            f::WORKSPACE_UUID: target.workspace_uuid,
            f::MEMBER_ID: target.member_id,
            f::RELATIVE_PATH: target.relative_path,
        });
        let read = match self.call(m::PROJECT_RULES_READ, params.clone()) {
            Ok(read) => read,
            Err(error) => return self.flash(error.to_string()),
        };
        let original = s(&read, f::CONTENT).to_owned();
        let edited = match editor::edit_text(self, &original) {
            Ok(Some(text)) if text != original => text,
            Ok(_) => return self.flash(t(crate::external_editor::UNCHANGED_KEY)),
            Err(message) => return self.flash(message),
        };
        let expected = if read[f::EXISTS].as_bool() == Some(true) {
            read[f::REPLY_CONTENT_HASH].clone()
        } else {
            Value::Null
        };
        params[f::CONTENT] = Value::from(edited);
        params[f::EXPECTED_HASH] = expected;
        match self.call(m::PROJECT_RULES_WRITE, params) {
            Ok(_) => self.flash(t("tui:rules.saved")),
            Err(error) if error.code == codes::PROJECT_RULES_CONFLICT => {
                self.flash(t("tui:rules.conflict"));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// `settings_changed` / `thread_memory_changed`：开着对应的面板就重拉。
    pub(crate) fn on_memory_event(&mut self, name: &str, data: &Value) {
        let wanted =
            matches!(&self.overlay, Some(Overlay::Memory(panel)) if panel.wants(name, data));
        if !wanted {
            return;
        }
        if let Some(Overlay::Memory(mut panel)) = self.overlay.take() {
            self.load_memory_panel(&mut panel);
            self.overlay = Some(Overlay::Memory(panel));
        }
    }
}
