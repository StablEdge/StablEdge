//! 屏与屏之间怎么走：启动屏 → 登录页（没登录时，只有团队版）→ 对话。StablEdge Me 没有账号，
//! 宿主的 `auth.status` 报本机身份，连上就进对话。

use serde_json::{json, Value};

use super::{Account, App, Screen, ThreadRef};
use crate::credential_store::CredentialStore;
#[cfg(not(feature = "me"))]
use crate::headless::connect::{logged_in, session_ready};
use crate::msg::Startup;
use crate::protocol::account::fields::DISPLAY_NAME;
use crate::protocol::{focus::FocusCaps, methods};
use crate::transcript::Block;

/// 找 `--thread` 指定的对话时一次列多少条（只在启动时查一次，足够覆盖全部对话）。
const THREAD_LOOKUP_LIMIT: u64 = 100_000;

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

impl App {
    pub(super) fn on_startup(&mut self, update: Startup) {
        let tx = self.tx();
        let Screen::Splash(splash) = &mut self.screen else {
            return;
        };
        match update {
            Startup::Phase(phase) => splash.phase = phase,
            Startup::Failed(reason) => splash.failed = Some(reason),
            Startup::OldGui => self.screen = Screen::OldGui,
            Startup::Done(connected) => {
                let connected = *connected;
                if let Err(reason) = connected.bridge.spawn_reader(tx) {
                    splash.failed = Some(reason);
                    return;
                }
                self.bridge = Some(connected.bridge);
                self.apply_hello(&connected.hello);
                self.credential_store = CredentialStore::parse(&connected.auth);
                #[cfg(not(feature = "me"))]
                if !session_ready(&connected.auth) {
                    let days = self.login_days.clone();
                    let form = crate::team_gate::LoginForm::new(connected.waited_restore, days);
                    self.screen = Screen::login(form);
                    return;
                }
                self.set_account(&connected.auth);
                self.enter_chat(&connected.hello["home"]);
                // 还没有模型服务商就直接进添加（W4b ⑦）。
                #[cfg(feature = "me")]
                self.me_models_first_run();
            }
        }
    }

    /// 记下 `hello` 应答里宿主的能力和策略（启动、断线重连后都走这里）。
    pub(super) fn apply_hello(&mut self, hello: &Value) {
        self.host_version = s(hello, "app_version").to_owned();
        self.host_headless = hello.get("headless").and_then(Value::as_bool);
        self.update = crate::update::UpdateNotice::parse(&hello["update"]);
        self.host = crate::protocol::host_info::HostInfo::parse(hello);
        #[cfg(not(feature = "me"))]
        {
            self.login_days = crate::team_gate::SessionDays::from_hello(&hello["login"]);
        }
        self.focus.caps = self.host.restrict_focus(FocusCaps::parse(&hello["focus"]));
        // 能力目录里「需浏览器授权」的标记跟着宿主走：换了宿主（重连）就重新拉。
        self.capabilities = None;
        crate::oauth::publish_available(&self.host);
        crate::account_cmds::publish_available(&self.host);
        crate::protocol::host_info::publish_hello_runtime_caps(hello);
        crate::manage::publish_available(&self.host);
        crate::manage::browser::publish_available(&self.host);
        crate::threads_manage::publish_available(&self.host);
        crate::sync_panels::publish_available(&self.host);
        crate::doc::publish_available(&self.host);
        crate::git_panel::publish_available(&self.host);
        crate::issues_panel::publish_available(&self.host);
        crate::projects::publish_available(&self.host);
        // 同事消息、通知中心、办公室与团队、账号服务：只有团队版有（登记点）。
        crate::team_gate::publish_available(&self.host);
        crate::account_data::publish_available(&self.host);
        crate::memory_panel::publish_available(&self.host);
        crate::storage::publish_available(&self.host);
        crate::folders::publish_available(&self.host);
        crate::forge::publish_available(&self.host);
        #[cfg(feature = "me")]
        crate::me_models::publish_available(&self.host);
        self.sync.enabled = hello[crate::sync::HELLO_FIELD].as_bool() == Some(true);
        self.set_mobile(&hello["mobile"]);
        self.apply_hello_ui_prefs(hello);
    }

    pub fn set_account(&mut self, status: &Value) {
        self.account = Account {
            username: s(status, "username").to_owned(),
            display_name: s(status, DISPLAY_NAME).trim().to_owned(),
            company: s(status, "company_name").to_owned(),
            #[cfg(not(feature = "me"))]
            company_uuid: s(status, "company_uuid").to_owned(),
            #[cfg(not(feature = "me"))]
            logged_in: logged_in(status),
            #[cfg(not(feature = "me"))]
            must_change_password: crate::team_gate::must_change_password(status),
            personal: crate::team_gate::personal(status),
            #[cfg(not(feature = "me"))]
            content_audit: crate::team_gate::AuditNotice::parse(status),
        };
        crate::team_gate::publish_personal(self.account.personal);
        self.credential_store = CredentialStore::parse(status);
    }

    /// 登录完成或启动时已登录：进对话屏，拉项目表和默认模型。
    pub fn enter_chat(&mut self, home: &Value) {
        self.screen = crate::app::Screen::Chat;
        if self.login_only {
            self.quit = true;
            return;
        }
        // 个人账号本来就没有企业名，不必再查。
        if self.account.company.is_empty() && !self.account.personal {
            if let Ok(status) = self.call(methods::AUTH_STATUS, json!({})) {
                let company = s(&status, "company_name").to_owned();
                if !company.is_empty() {
                    self.account.company = company;
                }
            }
        }
        self.refresh_workspaces();
        self.refresh_model();
        // 登录前 hello 里的手机能力位没有账号可查，进对话时按当前账号重拉。
        self.refresh_mobile();
        #[cfg(not(feature = "me"))]
        self.refresh_notice_counts();
        #[cfg(not(feature = "me"))]
        let connected = t!("tui:chat.welcome.connected", version = self.host_version);
        #[cfg(feature = "me")]
        let connected = t!("tui:chat.welcome.connectedMe", version = self.host_version);
        self.notice(connected);
        // 凭据存本地文件时说清在哪；这次登录没存下时警告（本次可用，宿主退出后要重登）。
        if let Some(line) = self.credential_store.notice() {
            self.notice(line);
        }
        if let Some(line) = self.credential_store.unsaved_warning() {
            self.warn(line);
        }
        if self.update.as_ref().is_some_and(|n| n.force) {
            self.show_update_required();
        }
        if home.get("configured").and_then(Value::as_bool) == Some(false) {
            self.warn(t!("tui:chat.noHome"));
        }
        self.mouse_hint();
        self.open_startup_thread();
        // 右侧对话栏看得见、列表还空着：安排一次重拉（主循环里做）。
        self.sidebar_need_list();
        #[cfg(not(feature = "me"))]
        self.password_change_gate();
        #[cfg(not(feature = "me"))]
        self.audit_notice_gate();
    }

    /// 启动参数 `--thread <id>`：第一次进对话屏时打开这条对话（同 `/use thread-…`）。
    /// 宿主读不存在的对话时只回空消息，分不出「空对话」和「没有这条」，所以先在对话列表里找；
    /// 找不到就提示一句，停在空对话。
    fn open_startup_thread(&mut self) {
        let Some(id) = self.startup_thread.take() else {
            return;
        };
        let rows = match self.call(
            methods::THREADS_LIST,
            json!({ "limit": THREAD_LOOKUP_LIMIT }),
        ) {
            Ok(Value::Array(rows)) => rows,
            Ok(_) => Vec::new(),
            Err(error) => return self.fail(&error),
        };
        let Some(row) = rows.iter().find(|row| s(row, "id") == id) else {
            return self.flash(t!("tui:chat.threadNotFound"));
        };
        let workspace = row
            .get("workspace_uuid")
            .and_then(Value::as_str)
            .and_then(|uuid| self.workspace_name(uuid));
        let thread = ThreadRef {
            id: id.clone(),
            title: s(row, "title").to_owned(),
            workspace,
        };
        let params = json!({ "thread_id": id, "limit": crate::commands::HISTORY_SEGMENTS });
        match self.call(methods::THREADS_MESSAGES, params) {
            Ok(history) => {
                self.open_thread(thread, &history);
                self.refresh_model();
            }
            Err(error) => self.fail(&error),
        }
    }

    /// `/window`、Ctrl+N：再开一个终端版（WT 里在当前窗口加标签页，否则新控制台），连同一个宿主。
    /// 成功不提示（新标签页 / 窗口自己就看得见）。
    pub fn open_window(&mut self) {
        match crate::term::from_gui::open_another() {
            Ok(()) => {}
            Err(error) if error.is_empty() => self.flash(t!("tui:chat.window.unsupported")),
            Err(error) => self.flash(t!("tui:chat.window.failed", error = error)),
        }
    }

    pub fn refresh_workspaces(&mut self) {
        if let Ok(Value::Array(rows)) = self.call(methods::WORKSPACES_LIST, json!({})) {
            self.workspaces = rows
                .iter()
                .map(|r| (s(r, "uuid").to_owned(), s(r, "name").to_owned()))
                .collect();
        }
    }

    /// 状态栏的模型：对话记住的，没有就用目录第一个。
    pub fn refresh_model(&mut self) {
        let mut params = json!({});
        if let Some(thread) = &self.thread {
            params["thread_id"] = Value::from(thread.id.clone());
        }
        let Ok(listing) = self.call(methods::MODELS_LIST, params) else {
            return;
        };
        let first = listing
            .get("keys")
            .and_then(Value::as_array)
            .and_then(|k| k.first())
            .and_then(Value::as_str);
        let current = listing.get("current").and_then(Value::as_str).or(first);
        if current.is_some() {
            self.model = current.map(str::to_owned);
        }
        if let Some(effort) = listing.get("current_effort").and_then(Value::as_str) {
            self.effort = Some(effort.to_owned());
        }
    }

    /// 切到一条对话：清屏，回显历史。
    pub fn open_thread(&mut self, thread: ThreadRef, history: &Value) {
        self.transcript.clear();
        self.sidebar.opened(&thread.id);
        self.thread = Some(thread);
        self.sync.reset_thread();
        self.restore_mode(history);
        self.paging_opened(history);
        let empty = Vec::new();
        let segments = history
            .get("segments")
            .and_then(Value::as_array)
            .unwrap_or(&empty);
        for segment in segments {
            self.replay_segment(segment);
        }
        let last_turn = self.transcript.turn_start;
        self.transcript.turn_start = self.transcript.blocks.len();
        self.reset_plan(last_turn);
        if let Some(model) = history.get("model").and_then(Value::as_str) {
            self.model = Some(model.to_owned());
        }
        // 有中断的 Complex 方案就出「继续 / 放弃」卡（以宿主为准）。
        self.harness.clear();
        self.refresh_harness();
        // 办公室（`office: true`）装上名单和团队模式；`/office`、`/use`、`--thread`、同步重拉都走这里。
        self.adopt_office(history);
    }

    pub(super) fn replay_segment(&mut self, segment: &Value) {
        let content = s(segment, "content");
        match s(segment, "seg_type") {
            "user" => {
                self.transcript.end_turn();
                self.transcript.begin_turn(content);
            }
            "assistant_final" => self.transcript.push(Block::Assistant {
                text: content.to_owned(),
                iteration: String::new(),
            }),
            "summary" => self.transcript.push(Block::Notice(t!(
                "tui:chat.summary",
                text = crate::text::one_line(content, 200)
            ))),
            "tool_call" => {
                let frame = json!({
                    "type": "tool_start", "tool": s(segment, "tool_name"),
                    "call_id": format!("h{}", self.transcript.blocks.len()), "input": content,
                });
                self.transcript.apply(&frame);
            }
            "plan" => self.transcript.replay_plan(segment.get("plan")),
            crate::workers::SEG_WORKER_GROUP => self.replay_workers(segment),
            "tool_result" => {
                if let Some(crate::transcript::Block::Tool(t)) = self.transcript.blocks.last_mut() {
                    t.state = crate::transcript::ToolState::Ok;
                    t.result = Some(crate::summary::result_line(content, 160));
                    t.retitle(content);
                }
            }
            _ => {}
        }
    }

    pub fn workspace_name(&self, uuid: &str) -> Option<String> {
        self.workspaces
            .iter()
            .find(|(u, _)| u == uuid)
            .map(|(_, n)| n.clone())
    }
}
