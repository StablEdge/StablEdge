//! `initialize` 的应答和登录：能力位、登录方式（对齐稿 v1.1 §3 `authMethods`）、`authenticate`、
//! 跟着宿主的 `auth_changed` 更新登录态。

use std::io::Write;

use serde_json::{json, Map, Value};

use super::agent::{parse, to_result, Agent, Handled};
use super::rpc::{errors, RpcError};
use super::schema::{
    AgentCapabilities, AuthMethod, AuthenticateRequest, Empty, Implementation, InitializeResponse,
    PromptCapabilities, SessionCapabilities, PROTOCOL_VERSION,
};
use super::translate::setup_error;
use crate::cli::LOGIN_SUBCOMMAND;
use crate::headless::codes::NOT_LOGGED_IN_CODE;
use crate::headless::connect::{principal_kind, session_ready};
use crate::headless::Package;
use crate::i18n::t;
use crate::protocol::{events, methods as bridge};

const AGENT_NAME: &str = "stabledge";
const AGENT_TITLE: &str = "StablEdge";
/// 唯一的登录方式 id。
pub const AUTH_METHOD_ID: &str = "stabledge-login";
const AUTH_TERMINAL: &str = "terminal";
/// 自家扩展只放 `_meta`（对齐稿 §2.2）。
const PRINCIPAL_KIND_META: &str = "com.stabledge/principal_kind";
const APP_VERSION_FIELD: &str = "app_version";

impl<W: Write> Agent<W> {
    pub(super) fn answer_initialize(&mut self, id: &Value) {
        let response = self.initialize_response();
        self.out.result(id, response);
    }

    pub(super) fn initialize_response(&self) -> InitializeResponse {
        let version = self.conn.hello[APP_VERSION_FIELD]
            .as_str()
            .map_or_else(|| crate::version::app_version().to_owned(), str::to_owned);
        let meta = principal_kind(&self.auth).map(|kind| {
            let mut meta = Map::new();
            meta.insert(PRINCIPAL_KIND_META.to_owned(), json!(kind));
            meta
        });
        InitializeResponse {
            protocol_version: PROTOCOL_VERSION,
            agent_capabilities: AgentCapabilities {
                load_session: true,
                prompt_capabilities: PromptCapabilities {
                    image: true,
                    audio: false,
                    embedded_context: true,
                },
                session_capabilities: SessionCapabilities::default(),
            },
            auth_methods: auth_methods(&self.auth, self.package, self.caps.auth.terminal),
            agent_info: Implementation {
                name: AGENT_NAME.to_owned(),
                title: AGENT_TITLE.to_owned(),
                version,
                meta,
            },
        }
    }

    pub(super) fn auth_required(&self) -> RpcError {
        RpcError::new(errors::AUTH_REQUIRED, t(login_hint(self.package)))
            .with_code(NOT_LOGGED_IN_CODE)
    }

    pub(super) fn require_login(&self) -> Result<(), RpcError> {
        if session_ready(&self.auth) {
            Ok(())
        } else {
            Err(self.auth_required())
        }
    }

    /// 重新问一次宿主的登录态（用户可能刚在终端或图形版登录了）。
    pub(super) fn authenticate(&mut self, params: Value) -> Handled {
        let request: AuthenticateRequest = parse(params)?;
        if request.method_id != AUTH_METHOD_ID {
            return Err(RpcError::invalid_params(request.method_id));
        }
        self.auth = self
            .conn
            .call(bridge::AUTH_STATUS, json!({}), None)
            .map_err(|error| setup_error(&error))?;
        self.require_login()?;
        to_result(Empty::default())
    }

    /// 宿主推送里和会话无关的：登录态变了。处理了返回 `true`。
    pub(super) fn on_auth_event(&mut self, name: &str, data: &Value) -> bool {
        if name != events::AUTH_CHANGED {
            return false;
        }
        self.auth = data.clone();
        true
    }
}

/// 已登录或宿主没有账号登录（Me）不给；纯终端包、IDE 声明了 `auth.terminal`、不在 Windows（npm 的启动器是批处理，规范要求
/// 这种情况不给终端类）给终端类 `stabledge-tui login`，其余给 agent 类（只有一句说明）。
pub(super) fn auth_methods(
    auth: &Value,
    package: Package,
    client_terminal: bool,
) -> Vec<AuthMethod> {
    if session_ready(auth) {
        return Vec::new();
    }
    let terminal = package == Package::Terminal && client_terminal && !cfg!(windows);
    vec![AuthMethod {
        id: AUTH_METHOD_ID.to_owned(),
        name: t("tui:acp.authName"),
        description: (!terminal).then(|| t(login_hint(package))),
        kind: terminal.then(|| AUTH_TERMINAL.to_owned()),
        args: terminal.then(|| vec![LOGIN_SUBCOMMAND.to_owned()]),
    }]
}

fn login_hint(package: Package) -> &'static str {
    match package {
        Package::Terminal => "tui:exec.loginTerminal",
        Package::Gui => "tui:exec.loginGui",
    }
}
