//! 一次扫码（新建账号或在已有账号上重新扫码）的状态：码、轮询在不在路上、要不要验证码、
//! 换了号要不要确认。轮询由 `app_connect.rs` 异步发（宿主每轮最多挂约 35 秒，还占着扫码会话），
//! 回包到了按 [`Scan::apply_poll`] 决定下一步，不叠发。

use crate::protocol::connect::login_state;

pub struct Scan {
    pub provider: String,
    /// 重新扫码的账号；新建时为 `None`。
    pub account_id: Option<String>,
    pub session_id: String,
    pub modules: Vec<Vec<bool>>,
    /// 新建时要的模型和权限（重新扫码不改）。
    pub model_key: Option<String>,
    pub permission: &'static str,
    /// 最近一轮轮询的状态。
    pub state: String,
    /// 在路上的那轮轮询的请求号。
    pub poll: Option<u64>,
    /// 宿主要验证码时的输入行。
    pub verify: Option<String>,
    /// 重新扫码的人换了号，等用户确认替换。
    pub identity_changed: bool,
}

/// 一轮轮询回来后下一步做什么。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PollStep {
    /// 再发一轮。
    Again,
    /// 停下等用户（输验证码、过期了按 r、出错了）。
    Wait,
    /// 扫码确认了：建号或换凭据。
    Finish,
}

impl Scan {
    pub fn new(provider: String, session_id: String, modules: Vec<Vec<bool>>) -> Self {
        Self {
            provider,
            account_id: None,
            session_id,
            modules,
            model_key: None,
            permission: crate::protocol::connect::PERMISSIONS[0],
            state: login_state::WAITING.to_owned(),
            poll: None,
            verify: None,
            identity_changed: false,
        }
    }

    /// 记下这一轮的状态。不认识的状态（宿主比客户端新）先停下，原样显示。
    pub fn apply_poll(&mut self, state: &str) -> PollStep {
        self.poll = None;
        state.clone_into(&mut self.state);
        match state {
            login_state::WAITING | login_state::SCANNED => PollStep::Again,
            login_state::NEED_VERIFY_CODE => {
                self.verify = Some(String::new());
                PollStep::Wait
            }
            login_state::CONFIRMED => PollStep::Finish,
            _ => PollStep::Wait,
        }
    }

    pub fn expired(&self) -> bool {
        self.state == login_state::EXPIRED
    }

    /// 二维码还该不该画（过期、已绑定、被拦下之后不画，免得有人再扫）。
    pub fn live(&self) -> bool {
        matches!(
            self.state.as_str(),
            login_state::WAITING | login_state::SCANNED | login_state::NEED_VERIFY_CODE
        )
    }
}

/// 解析 `channel.login.start` 的 `qr_modules`：不是非空正方形就当坏结果。
pub fn parse_modules(v: &serde_json::Value) -> Option<Vec<Vec<bool>>> {
    let modules: Vec<Vec<bool>> = v
        .as_array()?
        .iter()
        .map(|row| {
            row.as_array()
                .map(|cells| cells.iter().map(|c| c.as_bool() == Some(true)).collect())
        })
        .collect::<Option<_>>()?;
    let side = modules.len();
    if side == 0 || modules.iter().any(|row| row.len() != side) {
        return None;
    }
    Some(modules)
}
