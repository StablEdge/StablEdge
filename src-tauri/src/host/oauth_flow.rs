//! 四类授权（插件 OAuth、MCP OAuth、forge 设备码、CLI 目录登录）服务层共用的形状
//! （方案 C O1，对齐稿 v2 §9.5「桌面 17:3x」第 1 条）。
//!
//! 各领域的 `service` 都是 `begin/start → FlowStarted`、`complete_manual(flow_id, url)`、
//! `cancel(flow_id)`、`status`。服务层不知道「连接」：谁发起、结果推给谁由桥层
//! （`tui_bridge/oauth_flows.rs`）按 `flow_id` 记。
//!
//! `flow_id` 取 sha256(state) 的前 16 字节十六进制：state 本身不出宿主、不进日志，
//! 拿到 flow_id 也推不回 state。

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

/// `flow_id` 取哈希的前几个字节。
const FLOW_ID_BYTES: usize = 16;

/// 开不开系统浏览器。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserMode {
    /// 图形版命令：一定要开，开不了按各领域原来的行为报错（插件还会取消这次授权）。
    Always,
    /// 桥 `open_browser: "auto"`：有图形会话才开（[`super::environment::open_url_if_gui`]），
    /// 开不了降级成显示链接，**不取消**。
    Auto,
    /// 桥 `open_browser: "never"`：不开（客户端在 SSH 下）。
    Never,
}

impl BrowserMode {
    pub const AUTO: &'static str = "auto";
    pub const NEVER: &'static str = "never";

    /// 桥参数 `open_browser`：没给按 `auto`；不认识的值返回 `None`（参数错）。
    pub fn from_param(raw: Option<&str>) -> Option<Self> {
        match raw {
            None | Some(Self::AUTO) => Some(Self::Auto),
            Some(Self::NEVER) => Some(Self::Never),
            Some(_) => None,
        }
    }

    /// 桥上的两种模式开浏览器；返回开没开成。`Always` 由各领域按原行为自己开，这里当 `Auto`。
    pub fn open_for_terminal(self, url: &str) -> bool {
        match self {
            Self::Never => false,
            Self::Auto | Self::Always => super::environment::open_url_if_gui(url),
        }
    }
}

/// 一次授权失败：错误码复用各领域现有的（`PLUGIN_OAUTH_*`、`LOCAL_MCP_*`、`FORGE_OAUTH_*` 等）。
/// 不带原文说明：授权服务器回来的描述可能夹带任意文本，给用户看的话由桥按错误码映射文案键。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowFailure {
    pub code: String,
}

impl FlowFailure {
    pub fn new(code: impl Into<String>) -> Self {
        Self { code: code.into() }
    }
}

/// 一次授权的了结。
pub type FlowOutcome = Result<(), FlowFailure>;

/// 等了结的一端（桥层拿着）。发送端被丢掉（授权被顶掉、被取消、账号切换清空）时收到 `Err`。
pub type FlowDone = oneshot::Receiver<FlowOutcome>;

/// 报了结的一端（服务层拿着）。
#[derive(Debug)]
pub struct FlowNotifier(oneshot::Sender<FlowOutcome>);

impl FlowNotifier {
    /// 报了结；没人等了（桥连接已断开、已取消）就算了。
    pub fn notify(self, outcome: FlowOutcome) {
        let _ = self.0.send(outcome);
    }
}

/// 一对了结通道。
pub fn flow_channel() -> (FlowNotifier, FlowDone) {
    let (sender, receiver) = oneshot::channel();
    (FlowNotifier(sender), receiver)
}

/// 发起成功：授权页（loopback 类）或验证地址（设备码类）与倒计时。
#[derive(Debug)]
pub struct FlowStarted {
    pub flow_id: String,
    /// loopback 类是 `authorization_url`，设备码类是 `verification_url`。
    pub url: String,
    /// loopback 类的回调地址（粘回来的地址要与它同 host、同 port、同 path）。
    pub redirect_uri: Option<String>,
    /// 设备码类要用户输入的码。
    pub user_code: Option<String>,
    /// 过期时刻（Unix 毫秒）。
    pub expires_at_ms: i64,
    /// 设备码类建议的轮询间隔（秒）。
    pub interval_secs: Option<u32>,
    pub browser_opened: bool,
    /// 能不能把浏览器地址栏的回调地址粘回来（`complete_manual`）。
    pub manual_paste: bool,
    pub done: FlowDone,
}

/// `complete_manual` 不收的几种情况（桥映射成 `TUI_BRIDGE_OAUTH_FLOW_NOT_FOUND` /
/// `TUI_BRIDGE_OAUTH_MANUAL_INVALID` / `TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED`，最后一个只剩中转授权会产生）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManualError {
    /// 这次授权已经不在了（超时、取消、已了结、已经交过一次）。
    NotFound,
    /// 不是这次授权的回调：host / port / path 对不上、state 不对、参数重复。
    Invalid,
    /// 这次授权不收粘贴：回调落在中转服务上，宿主自己轮询取结果（`manual_paste: false`）。
    Unsupported,
}

/// state → flow_id（sha256 前 16 字节，小写十六进制）。
pub fn flow_id_for_state(state: &str) -> String {
    Sha256::digest(state.as_bytes())[..FLOW_ID_BYTES]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// 没有 state 的流程（CLI 设备码）用一个随机 flow_id。
pub fn random_flow_id() -> String {
    flow_id_for_state(&uuid::Uuid::new_v4().to_string())
}

/// 现在的 Unix 毫秒。
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// `after` 之后的 Unix 毫秒。
pub fn expires_at_ms(after: Duration) -> i64 {
    now_ms().saturating_add(i64::try_from(after.as_millis()).unwrap_or(i64::MAX))
}

#[cfg(test)]
#[path = "oauth_flow_tests.rs"]
mod tests;
