//! 「浏览器」页签调宿主（`browser.credentials.*`、`agent_browser.*`，对齐稿 §2.3）。
//! 面板已从 `overlay` 里取出来（见 `manage/app.rs`），这里直接改它的视图。
//! 不发 `scope_token`：宿主按当前账号范围自己取。删除总是先在页签里确认，再带 `confirm: true`。

use serde_json::{json, Value};

use super::{BrowserAction, BrowserView, Owner, Section, Sub};
use crate::app::App;
use crate::i18n::{t, tf};
use crate::manage::{ManagePanel, Tab, View};
use crate::protocol::browser::{caps, fields, methods, parse_credentials, AgentSettings};

const SAVED_KEY: &str = "tui:manage.browser.saved";
const DELETED_KEY: &str = "tui:manage.browser.deleted";
const MODE_SET_KEY: &str = "tui:manage.browser.modeSet";
const CLEARED_KEY: &str = "tui:manage.browser.cleared";

/// 登录方式取值的显示名（`tui:manage.browser.loginMode.<取值>`）。
pub fn mode_label(mode: &str) -> String {
    t(&format!("tui:manage.browser.loginMode.{mode}"))
}

impl App {
    /// 面板停在「浏览器」页签的列表上：拉一次内容，换成页签视图。别的页签、子视图里什么都不做。
    pub(in crate::manage) fn browser_enter(&mut self, panel: &mut ManagePanel) {
        if panel.tab != Tab::Browser || !matches!(panel.view, View::List) {
            return;
        }
        let mut view = BrowserView::default();
        self.browser_load(&mut view);
        panel.view = View::Browser(Box::new(view));
    }

    /// 页签按键的结果。换页签时先回列表、换好；落到「浏览器」以外的页签由列表接着管。
    pub(in crate::manage) fn browser_act(
        &mut self,
        panel: &mut ManagePanel,
        action: BrowserAction,
    ) {
        if let BrowserAction::Tab(forward) = action {
            panel.view = View::List;
            panel.tab = panel.tab.step(forward);
            panel.cursor = 0;
            panel.action = 0;
            return;
        }
        let View::Browser(view) = &mut panel.view else {
            return;
        };
        match action {
            BrowserAction::Tab(_) => {}
            BrowserAction::Reload => self.browser_load(view),
            BrowserAction::Save => self.browser_save(view),
            BrowserAction::Delete(id) => self.browser_delete(view, &id),
            BrowserAction::SetMode(mode) => {
                let done = tf(MODE_SET_KEY, &[("mode", &mode_label(mode))]);
                let params = json!({ fields::LOGIN_MODE: mode });
                self.browser_settings(view, methods::SETTINGS_SET, params, done);
            }
            BrowserAction::ClearChoices => {
                let params = json!({ fields::CONFIRM: true });
                let done = t(CLEARED_KEY);
                self.browser_settings(view, methods::LOGIN_CHOICES_CLEAR, params, done);
            }
        }
    }

    /// 两块分别拉：宿主没列的那块不调；一块失败不影响另一块。
    fn browser_load(&mut self, view: &mut BrowserView) {
        view.vault = if self.host.lists(caps::VAULT) {
            let params = json!({ fields::OWNER: view.owner.wire() });
            match self.call(methods::CREDENTIALS_LIST, params) {
                Ok(reply) => Section::Ready(parse_credentials(&reply).unwrap_or_default()),
                Err(e) => Section::Failed(e.to_string()),
            }
        } else {
            Section::Unsupported
        };
        view.settings = if self.host.lists(caps::AGENT_SETTINGS) {
            match self.call(methods::SETTINGS_GET, json!({})) {
                Ok(reply) => Section::Ready(AgentSettings::parse(&reply)),
                Err(e) => Section::Failed(e.to_string()),
            }
        } else {
            Section::Unsupported
        };
        view.clamp();
    }

    /// 保存表单：成了回列表重拉；宿主拒了留在表单里说原因（密码缓冲不清，用户可以改了再存）。
    fn browser_save(&mut self, view: &mut BrowserView) {
        let owner = view.owner;
        let Sub::Form(form) = &mut view.sub else {
            return;
        };
        let domain = form.domain.trim().to_owned();
        let params = upsert_params(
            form.id.as_deref(),
            &domain,
            form.username.trim(),
            &form.password,
            owner,
        );
        match self.call(methods::CREDENTIALS_UPSERT, params) {
            Ok(_) => {
                view.sub = Sub::List;
                self.browser_load(view);
                self.flash(tf(SAVED_KEY, &[("domain", &domain)]));
            }
            Err(e) => form.error = Some(e.to_string()),
        }
    }

    /// 删除（已确认）：应答带了列表就用它，没带就重拉。
    fn browser_delete(&mut self, view: &mut BrowserView, id: &str) {
        let params = json!({
            fields::ID: id,
            fields::OWNER: view.owner.wire(),
            fields::CONFIRM: true,
        });
        match self.call(methods::CREDENTIALS_DELETE, params) {
            Ok(reply) => {
                match parse_credentials(&reply) {
                    Some(items) => {
                        view.vault = Section::Ready(items);
                        view.clamp();
                    }
                    None => self.browser_load(view),
                }
                self.flash(t(DELETED_KEY));
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 改登录方式、清空记住的选择：应答同 `agent_browser.settings.get`。
    fn browser_settings(
        &mut self,
        view: &mut BrowserView,
        method: &str,
        params: Value,
        done: String,
    ) {
        match self.call(method, params) {
            Ok(reply) => {
                view.settings = Section::Ready(AgentSettings::parse(&reply));
                view.clamp();
                self.flash(done);
            }
            Err(e) => self.flash(e.to_string()),
        }
    }
}

/// `browser.credentials.upsert` 的参数（带密码：敏感方法，桥上用完清零归支6a 的 K-ZERO）。
pub fn upsert_params(
    id: Option<&str>,
    domain: &str,
    username: &str,
    password: &str,
    owner: Owner,
) -> Value {
    let mut params = json!({
        fields::DOMAIN: domain,
        fields::USERNAME: username,
        fields::PASSWORD: password,
        fields::OWNER: owner.wire(),
    });
    if let Some(id) = id {
        params[fields::ID] = json!(id);
    }
    params
}
