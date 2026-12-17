//! 个人令牌连代码托管账号（对齐稿 t1b §4.3）：`/forge-token <平台> [主机]` → 宿主给令牌创建页地址
//! （不联网、不开浏览器）→ 掩码粘贴令牌 → `forge.account.add`。
//!
//! 浮层借授权浮层（`Stage::Token`），调宿主在 [`flow`]。令牌只在这里的清零缓冲里：不进主输入框、
//! 草稿和历史，交给宿主时挪出来、用完清零；浮层不管怎么关，缓冲随 [`Zeroizing`] 一起清零。

mod flow;

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::panel::{edit, visible};
use super::PanelAction;

/// 请求、应答的字段名（宿主 `tui_bridge/forge_token.rs`）。
const PLATFORM: &str = "platform";
const HOST: &str = "host";
const TOKEN: &str = "token";
const INSECURE: &str = "allow_insecure_http";
const URL: &str = "url";
const DEVICE_FLOW: &str = "device_flow";
const LOGIN: &str = "login";
const TOKEN_MASK: &str = "token_mask";
const MISSING_SCOPES: &str = "missing_scopes";
/// 缺的权限之间的分隔。
const SCOPE_SEP: &str = ", ";
/// 令牌缓冲先留这么大：常见令牌粘进来不扩容，扩容会把旧缓冲留在内存里、清不到。
const TOKEN_CAPACITY: usize = 256;

pub struct TokenForm {
    /// 平台标识（宿主认的英文小写名，客户端不列举哪几家）。
    pub platform: String,
    /// 用户写的主机（可能带 `http://`），空就用平台默认；登记时原样交回，由宿主再规范化。
    pub host_arg: String,
    /// 宿主规范化后的主机（显示用）。
    pub host: String,
    /// 令牌创建页；宿主还没给（等明文确认）时为空。
    pub url: String,
    /// 这个主机也能用 `/forge-login` 设备码登录。
    pub device_flow: bool,
    pub input: Zeroizing<String>,
    /// 用户已经确认过明文传输：往后的请求都带 `allow_insecure_http`。
    pub allow_insecure: bool,
    /// 宿主说这个主机走 http：等用户再按一次 Enter 确认。
    pub confirm_insecure: bool,
    /// 已经交给宿主、还没回来（等的时候照常重画）。
    pub connecting: bool,
}

/// 连上以后要说的话（不含令牌）。
pub struct Connected {
    pub login: String,
    pub host: String,
    pub mask: String,
    /// 缺的权限（空就不提示）。
    pub missing_scopes: String,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// `/forge-token` 的参数：`<平台> [主机]`；没写平台或多写了词返回 `None`。
pub fn parse_args(args: &str) -> Option<(String, String)> {
    let mut words = args.split_whitespace();
    let platform = words.next()?.to_ascii_lowercase();
    let host = words.next().unwrap_or_default().to_owned();
    words.next().is_none().then_some((platform, host))
}

/// `forge.account.add` 的应答；没有 login 就当坏结果。
pub fn parse_connected(v: &Value) -> Option<Connected> {
    let login = text(v, LOGIN);
    if login.is_empty() {
        return None;
    }
    let missing: Vec<&str> = v
        .get(MISSING_SCOPES)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    Some(Connected {
        login,
        host: text(v, HOST),
        mask: text(v, TOKEN_MASK),
        missing_scopes: missing.join(SCOPE_SEP),
    })
}

impl TokenForm {
    pub fn new(platform: &str, host_arg: &str) -> Self {
        Self {
            platform: platform.to_owned(),
            host_arg: host_arg.to_owned(),
            host: String::new(),
            url: String::new(),
            device_flow: false,
            input: Zeroizing::new(String::with_capacity(TOKEN_CAPACITY)),
            allow_insecure: false,
            confirm_insecure: false,
            connecting: false,
        }
    }

    /// 显示名：规范化后的主机，还没有时用用户写的。
    pub fn shown_host(&self) -> &str {
        if self.host.is_empty() {
            &self.host_arg
        } else {
            &self.host
        }
    }

    /// `forge.token.url` 的参数。
    pub fn url_params(&self) -> Value {
        let mut params = json!({ PLATFORM: self.platform });
        if !self.host_arg.is_empty() {
            params[HOST] = json!(self.host_arg);
        }
        if self.allow_insecure {
            params[INSECURE] = json!(true);
        }
        params
    }

    /// `forge.account.add` 的参数（令牌只借用，`Value` 里那份由调用方用完即丢）。
    pub fn add_params(&self, token: &str) -> Value {
        let host = if self.host_arg.is_empty() {
            &self.host
        } else {
            &self.host_arg
        };
        let mut params = json!({ PLATFORM: self.platform, HOST: host, TOKEN: token });
        if self.allow_insecure {
            params[INSECURE] = json!(true);
        }
        params
    }

    /// 收下 `forge.token.url` 的应答；没有地址就当坏结果。
    pub fn apply_url(&mut self, v: &Value) -> bool {
        let url = text(v, URL);
        if url.is_empty() {
            return false;
        }
        self.url = url;
        self.host = text(v, HOST);
        self.device_flow = v.get(DEVICE_FLOW).and_then(Value::as_bool) == Some(true);
        self.confirm_insecure = false;
        true
    }

    /// 能不能往输入行里写：等确认、等应答、还没地址时都不行。
    fn editable(&self) -> bool {
        !self.confirm_insecure && !self.connecting && !self.url.is_empty()
    }

    /// 粘贴：令牌里没有空白，换行、空格一律去掉；返回是否改了输入。
    pub fn paste(&mut self, pasted: &str) -> bool {
        if !self.editable() {
            return false;
        }
        let before = self.input.len();
        self.input
            .extend(visible(pasted).filter(|c| !c.is_whitespace()));
        self.input.len() != before
    }

    pub fn key(&mut self, key: &KeyEvent) -> PanelAction {
        if key.code == KeyCode::Esc {
            return PanelAction::Close;
        }
        if self.connecting {
            return PanelAction::Stay;
        }
        if self.confirm_insecure {
            return if key.code == KeyCode::Enter {
                PanelAction::TokenInsecureOk
            } else {
                PanelAction::Stay
            };
        }
        if !self.editable() {
            return PanelAction::Stay;
        }
        match key.code {
            KeyCode::Enter if !self.input.is_empty() => {
                let fresh = String::with_capacity(TOKEN_CAPACITY);
                let token = Zeroizing::new(std::mem::replace(&mut *self.input, fresh));
                PanelAction::TokenAdd(token)
            }
            KeyCode::Char(c) if c.is_whitespace() => PanelAction::Stay,
            _ => {
                edit(&mut self.input, key);
                PanelAction::Stay
            }
        }
    }
}

#[cfg(test)]
#[path = "forge_token_tests.rs"]
mod tests;
