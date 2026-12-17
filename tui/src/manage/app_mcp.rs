//! 管理面板里 MCP 服务器的动作 → 宿主 `mcp.*`（从 `app.rs` 拆出）。
//!
//! 信任前先 `mcp.get` 取当前启动指纹，确认框里给用户看命令（或地址）和风险提示，确认后把同一个
//! 指纹带回 `mcp.trust`（宿主那边期间变了会拒）。删除先确认，再带 `confirm: true`。

use serde_json::{json, Value};

use super::app::{PARAM_ENABLED, PARAM_SERVER};
use super::{join_args, Confirm, ManagePanel, McpForm, SecretsView, View};
use crate::app::App;
use crate::i18n::{t, tf};
use crate::protocol::manage::McpDetail;
use crate::protocol::manage::{actions, methods, parse_secrets, parse_tools, Item, McpConfig};

const TEST_TITLE_KEY: &str = "tui:manage.test.title";
const LOGS_TITLE_KEY: &str = "tui:manage.logs.title";
const ACCEPTED_KEY: &str = "tui:manage.tools.accepted";
const SECRET_SAVED_KEY: &str = "tui:manage.secrets.saved";
const SECRET_DELETED_KEY: &str = "tui:manage.secrets.deleted";
/// 参数名。
const PARAM_FINGERPRINT: &str = "expected_fingerprint";
const PARAM_CONFIRM: &str = "confirm";
const PARAM_REFRESH: &str = "refresh";
const PARAM_TOOL: &str = "tool";
const PARAM_KEY: &str = "key";
const PARAM_VALUE: &str = "value";
const PARAM_CONFIG: &str = "config";

/// 确认框里显示的启动方式：本机进程是命令加参数，远程是地址。
fn launch_text(detail: &McpDetail) -> String {
    if !detail.url.is_empty() {
        return detail.url.clone();
    }
    let mut parts = vec![detail.command.clone()];
    parts.extend(detail.args.iter().cloned());
    join_args(&parts)
}

impl App {
    /// 取一台服务器的详情；取不到在提示行说原因。
    fn mcp_detail(&mut self, server: &str) -> Option<McpDetail> {
        match self.call(methods::MCP_GET, json!({ PARAM_SERVER: server })) {
            Ok(reply) => Some(McpDetail::parse(&reply)),
            Err(e) => {
                self.flash(e.to_string());
                None
            }
        }
    }

    /// 宿主给的 MCP 动作（启停、授权在 `app.rs`）。
    pub(super) fn mcp_run(&mut self, panel: &mut ManagePanel, item: &Item, action: &str) {
        let server = json!({ PARAM_SERVER: item.id });
        match action {
            actions::TRUST => self.mcp_trust_prompt(panel, item),
            actions::REVOKE_TRUST | actions::RESTART => {
                let method = if action == actions::RESTART {
                    methods::MCP_RESTART
                } else {
                    methods::MCP_REVOKE_TRUST
                };
                let reply = self.call(method, server);
                self.manage_done(panel, &item.name, reply);
            }
            actions::REVIEW_TOOLS | actions::TOOLS => {
                let params = json!({ PARAM_SERVER: item.id, PARAM_REFRESH: false });
                match self.call(methods::MCP_TOOLS_LIST, params) {
                    Ok(reply) => {
                        panel.view = View::Tools {
                            server: item.id.clone(),
                            name: item.name.clone(),
                            tools: parse_tools(&reply),
                            cursor: 0,
                        };
                    }
                    Err(e) => self.flash(e.to_string()),
                }
            }
            actions::TEST | actions::LOGS => {
                let (method, title) = if action == actions::TEST {
                    (methods::MCP_TEST, TEST_TITLE_KEY)
                } else {
                    (methods::MCP_LOGS, LOGS_TITLE_KEY)
                };
                match self.call(method, server) {
                    Ok(reply) => {
                        let lines = if action == actions::TEST {
                            super::texts::test_lines(&reply)
                        } else {
                            super::texts::log_lines(&reply)
                        };
                        panel.view = View::Text {
                            title: tf(title, &[("name", &item.name)]),
                            lines,
                            scroll: 0,
                        };
                    }
                    Err(e) => self.flash(e.to_string()),
                }
            }
            actions::EDIT => {
                if let Some(detail) = self.mcp_detail(&item.id) {
                    let form = McpForm::new(Some(item.id.clone()), &detail.config);
                    panel.view = View::Form(Box::new(form));
                }
            }
            actions::SECRETS => {
                if let Some(detail) = self.mcp_detail(&item.id) {
                    let view = SecretsView::new(item.id.clone(), item.name.clone(), detail.secrets);
                    panel.view = View::Secrets(view);
                }
            }
            _ => {}
        }
    }

    /// 信任前的确认框：命令（或地址）、宿主的风险提示和配置问题都摆出来。
    fn mcp_trust_prompt(&mut self, panel: &mut ManagePanel, item: &Item) {
        let Some(detail) = self.mcp_detail(&item.id) else {
            return;
        };
        let command = launch_text(&detail);
        let mut dangers = detail.dangers;
        dangers.extend(detail.problems);
        panel.view = View::Confirm(Confirm::Trust {
            id: item.id.clone(),
            name: item.name.clone(),
            fingerprint: detail.fingerprint,
            command,
            dangers,
        });
    }

    /// MCP 页签的「新建服务器」：空表单（默认本机进程）。
    pub(super) fn mcp_new(&mut self, panel: &mut ManagePanel) {
        if panel.can_config {
            panel.view = View::Form(Box::new(McpForm::new(None, &McpConfig::default())));
        }
    }

    /// 二次确认过了：删除带 `confirm: true`，信任带确认时看到的指纹。
    pub(super) fn mcp_confirmed(&mut self, panel: &mut ManagePanel, confirm: Confirm) {
        let (name, reply) = match confirm {
            Confirm::Delete { id, name } => {
                let params = json!({ PARAM_SERVER: id, PARAM_CONFIRM: true });
                (name, self.call(methods::MCP_DELETE, params))
            }
            Confirm::Trust {
                id,
                name,
                fingerprint,
                ..
            } => {
                let params = json!({ PARAM_SERVER: id, PARAM_FINGERPRINT: fingerprint });
                (name, self.call(methods::MCP_TRUST, params))
            }
        };
        self.manage_done(panel, &name, reply);
    }

    /// 工具列表换成宿主回的新列表（光标收回到范围里）。
    fn set_tools(&mut self, panel: &mut ManagePanel, reply: &Value) {
        self.capabilities = None;
        if let View::Tools { tools, cursor, .. } = &mut panel.view {
            *tools = parse_tools(reply);
            *cursor = (*cursor).min(tools.len().saturating_sub(1));
        }
    }

    pub(super) fn mcp_tool_toggle(
        &mut self,
        panel: &mut ManagePanel,
        server: &str,
        tool: &str,
        enabled: bool,
    ) {
        let params = json!({ PARAM_SERVER: server, PARAM_TOOL: tool, PARAM_ENABLED: enabled });
        match self.call(methods::MCP_TOOL_SET_ENABLED, params) {
            Ok(reply) => self.set_tools(panel, &reply),
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 接受全部新增 / 变更的工具。
    pub(super) fn mcp_accept(&mut self, panel: &mut ManagePanel, server: &str) {
        match self.call(methods::MCP_TOOLS_ACCEPT, json!({ PARAM_SERVER: server })) {
            Ok(reply) => {
                self.set_tools(panel, &reply);
                let count = reply["accepted"].as_u64().unwrap_or_default().to_string();
                self.flash(tf(ACCEPTED_KEY, &[("count", &count)]));
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 密钥列表换成宿主回的新状态。
    fn set_secrets(panel: &mut ManagePanel, reply: &Value) {
        if let View::Secrets(view) = &mut panel.view {
            view.secrets = parse_secrets(reply);
            view.cursor = view.cursor.min(view.secrets.len().saturating_sub(1));
        }
    }

    /// 值只经桥交给宿主（进钥匙串），不留在面板里，也不写日志。
    pub(super) fn mcp_secret_set(
        &mut self,
        panel: &mut ManagePanel,
        server: &str,
        key: &str,
        value: &str,
    ) {
        // `Value` 里这份副本由 `Bridge::request` 写完清零（敏感方法表）。
        let params = json!({ PARAM_SERVER: server, PARAM_KEY: key, PARAM_VALUE: value });
        match self.call(methods::MCP_SECRET_SET, params) {
            Ok(reply) => {
                Self::set_secrets(panel, &reply);
                self.flash(t(SECRET_SAVED_KEY));
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    pub(super) fn mcp_secret_delete(&mut self, panel: &mut ManagePanel, server: &str, key: &str) {
        let params = json!({ PARAM_SERVER: server, PARAM_KEY: key });
        match self.call(methods::MCP_SECRET_DELETE, params) {
            Ok(reply) => {
                Self::set_secrets(panel, &reply);
                self.flash(t(SECRET_DELETED_KEY));
            }
            Err(e) => self.flash(e.to_string()),
        }
    }

    /// 保存表单。保存不了把原因留在表单里改；存好了回列表、光标落在这台服务器上。
    pub(super) fn mcp_save(
        &mut self,
        panel: &mut ManagePanel,
        server: Option<String>,
        config: Value,
    ) {
        let mut params = json!({ PARAM_CONFIG: config });
        if let Some(id) = &server {
            params[PARAM_SERVER] = json!(id);
        }
        match self.call(methods::MCP_UPSERT, params) {
            Ok(reply) => {
                let saved = Item::parse(&reply["item"]);
                let id = saved.as_ref().map(|item| item.id.clone()).or(server);
                let name = saved.map(|item| item.name).unwrap_or_default();
                self.manage_done(panel, &name, Ok(reply));
                if let Some(id) = id {
                    panel.focus_id(&id);
                }
            }
            Err(e) => {
                if let View::Form(form) = &mut panel.view {
                    form.error = Some(e.to_string());
                }
            }
        }
    }
}
