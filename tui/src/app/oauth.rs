//! 授权浮层挂在 App 上（对齐稿 v2 §9.5）：入口（斜杠菜单、`/auth`）→ 查凭据 → 发起 → 等了结推送。
//!
//! 浮层调宿主时一直留在 `overlay` 里不取出来：`call` 等应答时照常处理推送，了结推送可能先到，
//! 它要能找到浮层并关掉；调完再按 flow_id 认回来，认不出（已经了结、被关掉）就什么都不做。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::{App, Overlay};
use crate::i18n::{t, tf};
use crate::oauth::{self, Credential, Domain, Flow, OAuthPanel, PanelAction, Stage};
use crate::protocol::host_info::{FORGE_OAUTH, OAUTH_MANUAL_PASTE};
use crate::protocol::methods;
use crate::protocol::oauth_login::CallbackKind;
use crate::slash::{KIND_CLI, KIND_MCP, KIND_PLUGIN};
use crate::transcript::Block;

const DONE_KEY: &str = "tui:oauth.done";
const CANCELLED_KEY: &str = "tui:oauth.cancelled";
const FAILED_TITLE_KEY: &str = "tui:oauth.failedTitle";
const INTERRUPTED_KEY: &str = "tui:oauth.interrupted";
const UNSUPPORTED_KEY: &str = "tui:oauth.unsupported";
const ALREADY_KEY: &str = "tui:oauth.alreadyAuthorized";
const BAD_REPLY_KEY: &str = "tui:oauth.badReply";
const PENDING_KEY: &str = "tui:oauth.command.pending";
const NONE_PENDING_KEY: &str = "tui:oauth.command.nonePending";
const NOT_FOUND_KEY: &str = "tui:oauth.command.notFound";
const DEVICE_DONE_KEY: &str = "tui:oauth.device.done";
const FORGE_UNSUPPORTED_KEY: &str = "tui:oauth.forge.unsupported";
/// 列名字时的分隔。
const NAME_SEP: &str = ", ";

/// CLI 初始化、终端类登录在前台跑（支6b）。
#[path = "oauth_run.rs"]
mod run;

impl App {
    fn oauth_panel(&mut self) -> Option<&mut OAuthPanel> {
        match self.overlay.as_mut() {
            Some(Overlay::OAuth(panel)) => Some(panel),
            _ => None,
        }
    }

    fn oauth_flow(&self) -> Option<&Flow> {
        match &self.overlay {
            Some(Overlay::OAuth(panel)) => panel.flow(),
            _ => None,
        }
    }

    /// 浮层还开着、正在等的就是这次授权。
    fn oauth_flow_is(&self, flow_id: &str) -> bool {
        self.oauth_flow().is_some_and(|f| f.flow_id == flow_id)
    }

    /// `/auth [名称]`：按插件 / MCP 的 id 或名字找（不分大小写）；不给名字就列出还没授权的。
    pub(crate) fn auth_command(&mut self, args: &str) {
        self.load_capabilities();
        let caps = self.capabilities.clone().unwrap_or_default();
        if args.is_empty() {
            let names: Vec<&str> = caps
                .iter()
                .filter(|c| c.auth_entry)
                .map(|c| c.name.as_str())
                .collect();
            if names.is_empty() {
                return self.flash(t(NONE_PENDING_KEY));
            }
            return self.notice(tf(PENDING_KEY, &[("names", &names.join(NAME_SEP))]));
        }
        let wanted = args.to_lowercase();
        let found = caps.iter().find(|c| {
            (c.kind == KIND_PLUGIN || c.kind == KIND_MCP)
                && (c.id.to_lowercase() == wanted || c.name.to_lowercase() == wanted)
        });
        match found {
            Some(cap) => self.begin_auth(&cap.kind, &cap.id, &cap.name),
            None => self.flash(tf(NOT_FOUND_KEY, &[("name", args)])),
        }
    }

    /// `/forge-login [主机]`：不给主机就不带 `host`，由宿主按自己的默认处理（客户端不写死哪家）。
    pub(crate) fn forge_login(&mut self, args: &str) {
        if !self.host.has(FORGE_OAUTH) {
            return self.flash(t(FORGE_UNSUPPORTED_KEY));
        }
        self.start_auth(Domain::Forge, args, args);
    }

    /// 授权入口：`kind` 是能力种类（plugin / mcp / cli），`id` 是插件 id / MCP server id / CLI 条目 id。
    pub(crate) fn begin_auth(&mut self, kind: &str, id: &str, name: &str) {
        let domain = match kind {
            KIND_PLUGIN => Domain::Plugin,
            KIND_MCP => Domain::Mcp,
            KIND_CLI => Domain::Cli,
            _ => return,
        };
        if !self.host.has(domain.capability()) {
            return self.flash(t(UNSUPPORTED_KEY));
        }
        self.start_auth(domain, id, name);
    }

    /// 插件先查凭据（多个要选、要 secret 先填），其余直接发起。
    fn start_auth(&mut self, domain: Domain, id: &str, name: &str) {
        let mut panel = OAuthPanel::new(domain, id, name, Stage::Starting);
        let mut credential = None;
        if domain == Domain::Plugin {
            let status = match self.call(methods::PLUGIN_OAUTH_STATUS, json!({ "plugin_id": id })) {
                Ok(v) => v,
                Err(e) => return self.fail(&e),
            };
            let mut pending: Vec<Credential> = oauth::parse_credentials(&status)
                .into_iter()
                .filter(|c| !c.authorized())
                .collect();
            if pending.len() > 1 {
                panel.stage = Stage::Choose {
                    credentials: pending,
                    cursor: 0,
                };
            } else if let Some(only) = pending.pop() {
                match OAuthPanel::pick(only) {
                    Ok(only) => credential = Some(only),
                    Err(stage) => panel.stage = *stage,
                }
            } else {
                // 条目上的「未授权」过时了：下次打开斜杠菜单重拉。
                self.capabilities = None;
                return self.flash(tf(ALREADY_KEY, &[("name", name)]));
            }
        }
        let now = matches!(panel.stage, Stage::Starting);
        self.overlay = Some(Overlay::OAuth(Box::new(panel)));
        if now {
            self.oauth_begin(credential.as_ref());
        }
    }

    /// 发起（插件要带选好的凭据）。宿主说不行就关浮层、在对话流里说原因。
    fn oauth_begin(&mut self, credential: Option<&Credential>) {
        let qr = crate::ui::oauth_wants_qr(&self.theme, self.size);
        let Some(panel) = self.oauth_panel() else {
            return;
        };
        panel.stage = Stage::Starting;
        panel.error = None;
        let domain = panel.domain;
        let params = oauth::begin_params(
            domain,
            &panel.target,
            credential.map(|c| c.id.as_str()),
            oauth::in_ssh(),
            qr,
        );
        let reply = self.call(domain.begin_method(), params);
        let paste = self.host.has(OAUTH_MANUAL_PASTE);
        // 等应答时被关掉了（断线）：不再管。
        if !matches!(&self.overlay, Some(Overlay::OAuth(p)) if matches!(p.stage, Stage::Starting)) {
            return;
        }
        // CLI 的 Terminal 类：宿主给了能跑的 `exec` 就能在这里前台跑，否则只显示命令。
        let run = reply.as_ref().ok().filter(|_| domain == Domain::Cli);
        if let Some(stage) = run.and_then(|v| self.run_stage(v, false)) {
            if let Some(panel) = self.oauth_panel() {
                panel.stage = stage;
            }
            return;
        }
        let callback = reply.as_ref().map(CallbackKind::of).unwrap_or_default();
        let flow = reply.map(|v| Flow::parse(domain, &v, paste));
        match flow {
            Ok(Some(flow)) => {
                if let Some(panel) = self.oauth_panel() {
                    panel.start(flow);
                    panel.callback = callback;
                }
            }
            Ok(None) => {
                self.overlay = None;
                self.warn(t(BAD_REPLY_KEY));
            }
            Err(e) => {
                self.overlay = None;
                self.oauth_failed(&e);
            }
        }
    }

    /// 浮层开着时的按键；返回是否归它（开着就全归它，不漏到输入框）。
    pub(super) fn oauth_key(&mut self, key: KeyEvent) -> bool {
        let Some(panel) = self.oauth_panel() else {
            return false;
        };
        match panel.key(key) {
            PanelAction::Stay => {}
            PanelAction::Close => {
                // 用户自己（或在这里）跑完登录命令回来：条目状态重拉。
                if let Some(Overlay::OAuth(panel)) = self.overlay.take() {
                    if matches!(panel.stage, Stage::RunYourself { .. } | Stage::Run(_)) {
                        self.capabilities = None;
                    }
                }
            }
            PanelAction::Cancel => {
                if let Some(overlay) = self.overlay.take() {
                    self.drop_overlay(overlay);
                }
                self.flash(t(CANCELLED_KEY));
            }
            PanelAction::Begin(credential) => self.oauth_begin(Some(&credential)),
            PanelAction::SetSecret(credential, secret) => self.oauth_set_secret(credential, secret),
            PanelAction::Submit(url) => self.oauth_submit(url),
            PanelAction::TokenAdd(token) => self.token_add(token),
            PanelAction::TokenInsecureOk => self.token_insecure_ok(),
            PanelAction::RunHere => self.oauth_run_here(),
            PanelAction::ContinueLogin => self.oauth_begin(None),
        }
        true
    }

    /// 粘贴归浮层（落进当前输入行）；返回是否吞掉了。
    pub(super) fn oauth_paste(&mut self, text: &str) -> bool {
        let Some(panel) = self.oauth_panel() else {
            return false;
        };
        panel.paste(text);
        true
    }

    /// 浮层被关掉（Esc、Ctrl+C）：发起了的让宿主取消。宿主那边已经了结时回 FLOW_NOT_FOUND，不用管。
    pub(super) fn oauth_cancel(&mut self, panel: &OAuthPanel) {
        if let Some(flow) = panel.flow() {
            let _ = self.call(
                flow.domain.cancel_method(),
                json!({ "flow_id": flow.flow_id }),
            );
        }
    }

    /// 先存 client secret（只经桥交给宿主，不留在浮层里），存好了再发起。
    fn oauth_set_secret(&mut self, credential: Credential, secret: Zeroizing<String>) {
        let Some(panel) = self.oauth_panel() else {
            return;
        };
        // `Value` 里这份副本由 `Bridge::request` 写完清零（敏感方法表）。
        let params = json!({
            "plugin_id": panel.target,
            "credential_id": credential.id,
            "secret": secret.as_str(),
        });
        match self.call(methods::PLUGIN_OAUTH_CLIENT_SECRET_SET, params) {
            Ok(_) => self.oauth_begin(Some(&credential)),
            Err(e) => {
                if let Some(panel) = self.oauth_panel() {
                    panel.error = Some(oauth::failure_text(&e));
                }
            }
        }
    }

    /// 把粘回来的回调地址交给宿主。地址不对、宿主不收这类回调、这次已经不在（可能已在图形版那头
    /// 了结）都留在粘贴框里说明（[`oauth::keeps_flow`]）；别的错就关浮层。
    fn oauth_submit(&mut self, url: Zeroizing<String>) {
        let Some(flow) = self.oauth_flow() else {
            return;
        };
        let (domain, flow_id) = (flow.domain, flow.flow_id.clone());
        let Some(method) = domain.manual_method() else {
            return;
        };
        let params = json!({ "flow_id": flow_id, "callback_url": url.as_str() });
        drop(url);
        let reply = self.call(method, params);
        if !self.oauth_flow_is(&flow_id) {
            return;
        }
        match reply {
            Ok(_) => {
                if let Some(panel) = self.oauth_panel() {
                    panel.submitted();
                }
            }
            Err(e) if oauth::keeps_flow(&e.code) => {
                if let Some(panel) = self.oauth_panel() {
                    panel.error = Some(oauth::paste_failure_text(&e));
                }
            }
            Err(e) => {
                self.overlay = None;
                self.oauth_failed(&e);
            }
        }
    }

    /// `*.oauth.completed`：只认浮层正在等的那次；成了重拉能力目录（条目上的「未授权」要去掉）。
    pub(super) fn on_oauth_completed(&mut self, name: &str, data: &Value) {
        let Some(done) = oauth::parse_completed(name, data) else {
            return;
        };
        if !self.oauth_flow_is(&done.flow_id) {
            return;
        }
        let Some(Overlay::OAuth(panel)) = self.overlay.take() else {
            return;
        };
        if panel.domain != done.domain {
            self.overlay = Some(Overlay::OAuth(panel));
            return;
        }
        match done.outcome {
            Ok(()) => {
                self.capabilities = None;
                let key = if panel.domain.device_code() {
                    DEVICE_DONE_KEY
                } else {
                    DONE_KEY
                };
                self.notice(tf(key, &[("name", &panel.name)]));
            }
            Err(e) => self.oauth_failed(&e),
        }
    }

    fn oauth_failed(&mut self, error: &crate::msg::RemoteError) {
        self.transcript.push(Block::Error {
            title: t(FAILED_TITLE_KEY),
            message: oauth::failure_text(error),
        });
    }

    /// 断线：宿主那头已经把这条连接发起的授权都取消了，浮层关掉、让用户重来。
    pub(super) fn oauth_interrupted(&mut self) {
        if matches!(self.overlay, Some(Overlay::OAuth(_))) {
            self.overlay = None;
            self.warn(t(INTERRUPTED_KEY));
        }
    }

    /// 倒计时在走：主循环每秒重画。
    pub(super) fn oauth_ticking(&self) -> bool {
        matches!(&self.overlay, Some(Overlay::OAuth(p)) if p.ticking(oauth::now_ms()))
    }
}

#[cfg(test)]
#[path = "oauth_tests.rs"]
mod tests;
