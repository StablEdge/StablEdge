//! 授权浮层的状态机：选凭据 → （要的话）填 client secret → 发起 → 等浏览器回来或把地址粘回来。
//! 只管按键和粘贴落到哪，调宿主由 `app/oauth.rs` 做。浮层自带单行输入，粘贴和打字都不进主输入框。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use zeroize::{Zeroize, Zeroizing};

use super::{left_secs, Credential, Domain, Flow, RunStep, TokenForm};
use crate::protocol::oauth_login::CallbackKind;
use crate::term::hyperlink::Link;

pub enum Stage {
    /// 一个插件有好几个凭据要授权：先选一个。
    Choose {
        credentials: Vec<Credential>,
        cursor: usize,
    },
    /// 先填 client secret（掩码显示）。
    Secret {
        credential: Credential,
        input: String,
    },
    /// 已经发给宿主、还没回来。
    Starting,
    /// 授权进行中；`input` 是粘回来的回调地址，`submitted` 表示已经交给宿主、等它了结。
    Flow {
        flow: Flow,
        input: String,
        submitted: bool,
    },
    /// CLI 的 Terminal 类登录：只显示要用户自己跑的命令（不执行），没有 flow 要取消。
    RunYourself { command_line: String },
    /// CLI 的初始化或终端类登录，能在这里前台跑（支6b C10、K-CLIINIT，见 [`RunStep`]）。
    Run(Box<RunStep>),
    /// `/forge-token`：看令牌创建页地址、掩码粘贴令牌（[`TokenForm`]）。
    Token(Box<TokenForm>),
}

/// 按键的结果，由 `App` 去调宿主。
pub enum PanelAction {
    Stay,
    /// 关掉浮层（还没发起，不用通知宿主）。
    Close,
    /// 关掉并让宿主取消这次授权。
    Cancel,
    /// 发起这个凭据的授权。
    Begin(Credential),
    /// 先存 client secret，存好了再发起（缓冲从浮层挪出来，用完即清零）。
    SetSecret(Credential, Zeroizing<String>),
    /// 把粘回来的回调地址交给宿主（地址里带授权码，用完即清零）。
    Submit(Zeroizing<String>),
    /// 把粘好的令牌交给宿主登记（缓冲从浮层挪出来，用完即清零）。
    TokenAdd(Zeroizing<String>),
    /// 用户再按了一次 Enter，确认主机走 http、令牌明文传输。
    TokenInsecureOk,
    /// 在这个终端前台跑 [`Stage::Run`] 的命令。
    RunHere,
    /// 初始化做完了：接着发起登录。
    ContinueLogin,
}

pub struct OAuthPanel {
    pub domain: Domain,
    /// 授权对象的 id（插件 id、MCP server id、forge host、CLI 条目 id）。
    pub target: String,
    /// 显示名。
    pub name: String,
    pub stage: Stage,
    /// 最近一次出错（地址不对、存 secret 失败），显示在输入行下面。
    pub error: Option<String>,
    /// 这次授权的回调怎么回来（发起应答的 `callback_kind`）：粘贴提示按它选。
    pub callback: CallbackKind,
    /// 这一帧链接画在哪（画的时候回填，画完补写 OSC 8 后清空）。
    pub links: Vec<Link>,
}

/// 地址里的主机（`https://a.example/x` → `a.example`）。
fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

/// 只留可见字符：粘贴里的换行、制表符等一律去掉（回调地址和 secret 都是一行）。
pub(super) fn visible(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars().filter(|c| !c.is_control())
}

/// 单行输入的按键：打字、退格、Ctrl+U 清空；返回 true 表示收下了。
pub(super) fn edit(input: &mut String, key: &KeyEvent) -> bool {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    match key.code {
        KeyCode::Char('u') if ctrl => input.clear(),
        KeyCode::Char(c)
            if !key
                .modifiers
                .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
        {
            input.push(c);
        }
        KeyCode::Backspace => {
            input.pop();
        }
        _ => return false,
    }
    true
}

impl OAuthPanel {
    pub fn new(domain: Domain, target: &str, name: &str, stage: Stage) -> Self {
        Self {
            domain,
            target: target.to_owned(),
            name: name.to_owned(),
            stage,
            error: None,
            callback: CallbackKind::default(),
            links: Vec::new(),
        }
    }

    /// 选好的凭据：要 secret 就先填，否则直接发起。
    pub fn pick(credential: Credential) -> Result<Credential, Box<Stage>> {
        if credential.needs_client_secret {
            Err(Box::new(Stage::Secret {
                credential,
                input: String::new(),
            }))
        } else {
            Ok(credential)
        }
    }

    pub fn flow(&self) -> Option<&Flow> {
        match &self.stage {
            Stage::Flow { flow, .. } => Some(flow),
            _ => None,
        }
    }

    pub fn start(&mut self, flow: Flow) {
        self.error = None;
        // `/forge-login` 没写主机：用验证地址的主机当名字。
        if self.name.is_empty() {
            self.name = host_of(&flow.url).to_owned();
        }
        self.stage = Stage::Flow {
            flow,
            input: String::new(),
            submitted: false,
        };
    }

    /// 宿主收下了粘回来的地址：等它推了结。
    pub fn submitted(&mut self) {
        if let Stage::Flow { submitted, .. } = &mut self.stage {
            *submitted = true;
        }
        self.error = None;
    }

    /// 倒计时在走（每秒重画）。
    pub fn ticking(&self, now_ms: i64) -> bool {
        self.flow()
            .and_then(|f| left_secs(f.expires_at, now_ms))
            .is_some_and(|left| left > 0)
    }

    /// 粘贴：落进当前这一步的输入行；这一步没有输入行也吞掉，不漏到主输入框。
    pub fn paste(&mut self, text: &str) {
        match &mut self.stage {
            Stage::Secret { input, .. } => input.extend(visible(text)),
            Stage::Flow {
                flow,
                input,
                submitted,
            } if flow.manual_paste => {
                // 地址前后常带空格：去掉再接上。
                input.extend(visible(text.trim()));
                *submitted = false;
                self.error = None;
            }
            Stage::Token(form) => {
                if form.paste(text) {
                    self.error = None;
                }
            }
            _ => {}
        }
    }

    pub fn key(&mut self, key: KeyEvent) -> PanelAction {
        match &mut self.stage {
            Stage::Choose {
                credentials,
                cursor,
            } => match key.code {
                KeyCode::Esc => return PanelAction::Close,
                KeyCode::Up => *cursor = cursor.saturating_sub(1),
                KeyCode::Down => *cursor = (*cursor + 1).min(credentials.len().saturating_sub(1)),
                KeyCode::Enter => {
                    if let Some(credential) = credentials.get(*cursor).cloned() {
                        match Self::pick(credential) {
                            Ok(credential) => return PanelAction::Begin(credential),
                            Err(stage) => self.stage = *stage,
                        }
                    }
                }
                _ => {}
            },
            Stage::Secret { credential, input } => match key.code {
                KeyCode::Esc => {
                    input.zeroize();
                    return PanelAction::Close;
                }
                KeyCode::Enter if !input.is_empty() => {
                    let secret = Zeroizing::new(std::mem::take(input));
                    return PanelAction::SetSecret(credential.clone(), secret);
                }
                _ => {
                    edit(input, &key);
                }
            },
            Stage::Starting => {}
            Stage::Token(form) => {
                let before = form.input.len();
                let action = form.key(&key);
                if form.input.len() != before {
                    self.error = None;
                }
                return action;
            }
            Stage::RunYourself { .. } => {
                if matches!(key.code, KeyCode::Esc | KeyCode::Enter) {
                    return PanelAction::Close;
                }
            }
            Stage::Run(step) => return step.key(&key),
            Stage::Flow {
                flow,
                input,
                submitted,
            } => {
                if key.code == KeyCode::Esc {
                    return PanelAction::Cancel;
                }
                if !flow.manual_paste {
                    return PanelAction::Stay;
                }
                if key.code == KeyCode::Enter {
                    let url = input.trim();
                    if !url.is_empty() && !*submitted {
                        return PanelAction::Submit(Zeroizing::new(url.to_owned()));
                    }
                } else if edit(input, &key) {
                    // 改了地址：之前的错误和「已提交」都作废。
                    *submitted = false;
                    self.error = None;
                }
            }
        }
        PanelAction::Stay
    }
}

/// 浮层不管怎么关（Esc、了结、断线、被换掉），没交出去的 client secret 都清零。
impl Drop for OAuthPanel {
    fn drop(&mut self) {
        if let Stage::Secret { input, .. } = &mut self.stage {
            input.zeroize();
        }
    }
}

#[cfg(test)]
#[path = "panel_tests.rs"]
mod tests;
