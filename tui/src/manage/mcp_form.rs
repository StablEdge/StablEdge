//! MCP 字段表单（K5-A）：名字、传输方式、命令、参数、工作目录、地址、说明。
//! 只提交显示着的栏位；环境变量、请求头等表单里没有的设置宿主照旧保留（`mcp.upsert`）。

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::{json, Value};

use super::forms::edit;
use super::PanelAction;
use crate::protocol::manage::McpConfig;

/// 表单栏位：（`mcp.upsert` 的 `config` 键，显示名的语言键）。
pub const FIELDS: [(&str, &str); 7] = [
    ("name", "tui:manage.form.name"),
    ("transport", "tui:manage.form.transport"),
    ("command", "tui:manage.form.command"),
    ("args", "tui:manage.form.args"),
    ("cwd", "tui:manage.form.cwd"),
    ("url", "tui:manage.form.url"),
    ("description", "tui:manage.form.description"),
];
const F_NAME: usize = 0;
pub const F_TRANSPORT: usize = 1;
const F_COMMAND: usize = 2;
const F_ARGS: usize = 3;
const F_CWD: usize = 4;
const F_URL: usize = 5;
const F_DESCRIPTION: usize = 6;
/// 传输方式（宿主 `mcp::constants_text::TRANSPORT_*`）；本机进程用命令那几栏，远程用地址。
pub const TRANSPORTS: [&str; 3] = ["stdio", "http", "sse"];
const STDIO: &str = "stdio";
const REQUIRED_KEY: &str = "tui:manage.form.required";

/// 参数按空白分开；双引号里的空白不分（`"a b" c` → `a b`、`c`）。
pub fn split_args(text: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in text.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    args.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        args.push(current);
    }
    args
}

/// [`split_args`] 反过来：空的、带空白的参数加上双引号。
pub fn join_args(args: &[String]) -> String {
    args.iter()
        .map(|a| {
            if a.is_empty() || a.chars().any(char::is_whitespace) {
                format!("\"{a}\"")
            } else {
                a.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn wrap_step(len: usize, at: usize, forward: bool) -> usize {
    if forward {
        (at + 1) % len
    } else {
        (at + len - 1) % len
    }
}

pub struct McpForm {
    /// 改哪台服务器；`None` 是新建。
    pub server: Option<String>,
    /// 各栏的值（下标同 [`FIELDS`]）。
    pub values: [String; 7],
    /// 光标在哪一栏（[`FIELDS`] 的下标）。
    pub field: usize,
    /// 保存不了的原因（已按当前语言取好）。
    pub error: Option<String>,
}

impl McpForm {
    pub fn new(server: Option<String>, config: &McpConfig) -> Self {
        let transport = if config.transport.is_empty() {
            STDIO.to_owned()
        } else {
            config.transport.clone()
        };
        Self {
            server,
            values: [
                config.name.clone(),
                transport,
                config.command.clone(),
                join_args(&config.args),
                config.cwd.clone(),
                config.url.clone(),
                config.description.clone(),
            ],
            field: F_NAME,
            error: None,
        }
    }

    fn local(&self) -> bool {
        self.values[F_TRANSPORT] == STDIO
    }

    /// 现在显示哪几栏（本机进程不显示地址，远程不显示命令、参数、目录）。
    pub fn visible(&self) -> Vec<usize> {
        let middle: &[usize] = if self.local() {
            &[F_COMMAND, F_ARGS, F_CWD]
        } else {
            &[F_URL]
        };
        let mut fields = vec![F_NAME, F_TRANSPORT];
        fields.extend_from_slice(middle);
        fields.push(F_DESCRIPTION);
        fields
    }

    fn step(&mut self, forward: bool) {
        let fields = self.visible();
        let at = fields.iter().position(|f| *f == self.field).unwrap_or(0);
        self.field = fields[wrap_step(fields.len(), at, forward)];
    }

    fn cycle_transport(&mut self, forward: bool) {
        let at = TRANSPORTS
            .iter()
            .position(|t| *t == self.values[F_TRANSPORT])
            .unwrap_or(0);
        self.values[F_TRANSPORT] = TRANSPORTS[wrap_step(TRANSPORTS.len(), at, forward)].to_owned();
    }

    /// 要提交的 `config`：只带显示着的栏位。必填的没填返回那一栏显示名的语言键。
    pub fn config(&self) -> Result<Value, &'static str> {
        let required = if self.local() { F_COMMAND } else { F_URL };
        for field in [F_NAME, required] {
            if self.values[field].trim().is_empty() {
                return Err(FIELDS[field].1);
            }
        }
        let mut config = json!({});
        for field in self.visible() {
            let (key, _) = FIELDS[field];
            config[key] = if field == F_ARGS {
                json!(split_args(&self.values[field]))
            } else {
                json!(self.values[field].trim())
            };
        }
        Ok(config)
    }

    /// 表单的按键；Esc 回列表（返回 `Refresh`），Enter 校验后保存。
    pub fn key(&mut self, key: &KeyEvent) -> Option<PanelAction> {
        match key.code {
            KeyCode::Esc => return Some(PanelAction::Refresh),
            KeyCode::Tab | KeyCode::Down => self.step(true),
            KeyCode::BackTab | KeyCode::Up => self.step(false),
            KeyCode::Left | KeyCode::Right | KeyCode::Char(' ') if self.field == F_TRANSPORT => {
                self.cycle_transport(key.code != KeyCode::Left);
            }
            KeyCode::Enter => match self.config() {
                Ok(config) => {
                    return Some(PanelAction::Save {
                        server: self.server.clone(),
                        config,
                    });
                }
                Err(label) => {
                    let name = crate::i18n::t(label);
                    self.error = Some(crate::i18n::tf(REQUIRED_KEY, &[("field", &name)]));
                }
            },
            _ if self.field != F_TRANSPORT => {
                if edit(&mut self.values[self.field], key) {
                    self.error = None;
                }
            }
            _ => {}
        }
        None
    }

    /// 粘贴进当前栏（传输方式那一栏不收）。
    pub fn paste(&mut self, text: &str) -> bool {
        if self.field == F_TRANSPORT {
            return false;
        }
        self.values[self.field].extend(text.chars().filter(|c| !c.is_control()));
        true
    }
}
