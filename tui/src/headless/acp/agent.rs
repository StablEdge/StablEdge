//! 适配器的状态和 IDE 请求的分发：会话的建 / 载入 / 续用 / 关闭 / 列表、模式与配置项。
//! 初始化和登录在 [`super::init`]，一轮的收发在 [`super::turns`]，取消和收尾在 [`super::cancel`]。

use std::collections::HashMap;
use std::io::Write;
use std::path::Path;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use super::methods;
use super::prompt::Scratch;
use super::rpc::{errors, Incoming, RpcError, Writer};
use super::schema::{
    CancelRequest, ClientCapabilities, ConfigOption, ConfigOptionsResponse, Empty,
    InitializeRequest, ListSessionsRequest, LoadSessionRequest, NewSessionRequest,
    SessionNotification, SessionRef, SessionSetup, SessionUpdate, SetConfigOptionRequest,
    SetModeRequest, TextContent,
};
use super::session::{self, config, Change, Session};
use super::translate::{replay, setup_error};
use super::turns::Pending;
use super::Event;
use crate::headless::client::CallError;
use crate::headless::connect::Connection;
use crate::headless::threads::{self, Place};
use crate::headless::Package;
use crate::i18n::t;
use crate::protocol::{codes, methods as bridge};

const NOTICE_INFO: &str = "info";
/// `session/resume` 只为取对话记下的模式（顺带确认对话在），要一段就够。
const RESUME_PROBE_LIMIT: u64 = 1;

/// 桥上的参数和应答字段。
mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const LIMIT: &str = "limit";
    pub const SEGMENTS: &str = "segments";
    pub const MODE: &str = "mode";
    pub const MODEL: &str = "model";
    pub const EFFORT: &str = "effort";
}

/// 处理结果：`Ok(Some)` 当场回 `result`；`Ok(None)` 已经回过，或等这一轮结束再回。
pub(super) type Handled = Result<Option<Value>, RpcError>;

pub(super) struct Agent<W: Write> {
    pub(super) conn: Connection<Event>,
    pub(super) out: Writer<W>,
    pub(super) package: Package,
    pub(super) caps: ClientCapabilities,
    /// 最新的登录态（`hello.auth`，之后跟 `auth_changed`）。
    pub(super) auth: Value,
    pub(super) sessions: HashMap<String, Session>,
    /// `stream_id` → `sessionId`。
    pub(super) streams: HashMap<String, String>,
    pub(super) pending: HashMap<u64, Pending>,
    /// 最近一次 `models.list`（模型目录各会话共用）。
    pub(super) catalog: Value,
    pub(super) scratch: Scratch,
}

pub(super) fn parse<T: DeserializeOwned>(params: Value) -> Result<T, RpcError> {
    serde_json::from_value(params).map_err(|error| RpcError::invalid_params(error.to_string()))
}

pub(super) fn to_result(value: impl Serialize) -> Handled {
    Ok(Some(serde_json::to_value(value).unwrap_or(Value::Null)))
}

impl<W: Write> Agent<W> {
    pub(super) fn new(
        conn: Connection<Event>,
        out: Writer<W>,
        package: Package,
        caps: ClientCapabilities,
    ) -> Self {
        let auth = conn.auth().clone();
        Self {
            conn,
            out,
            package,
            caps,
            auth,
            sessions: HashMap::new(),
            streams: HashMap::new(),
            pending: HashMap::new(),
            catalog: Value::Null,
            scratch: Scratch::default(),
        }
    }

    pub(super) fn notify(&mut self, session_id: &str, update: SessionUpdate) {
        let params = SessionNotification {
            session_id: session_id.to_owned(),
            update,
        };
        self.out.notify(methods::SESSION_UPDATE, params);
    }

    /// 给 IDE 发一段 Agent 消息（说明类）。
    pub(super) fn say(&mut self, session_id: &str, text: String) {
        let content = TextContent::of(text);
        self.notify(session_id, SessionUpdate::AgentMessageChunk { content });
    }

    /// IDE 的一行。
    pub(super) fn on_line(&mut self, line: &str) {
        match Incoming::parse(line) {
            Err(id) => self
                .out
                .error(&id, &RpcError::new(errors::PARSE, t("tui:acp.parseError"))),
            Ok(Incoming::Request { id, method, params }) => {
                match self.request(&id, &method, params) {
                    Ok(Some(result)) => self.out.result(&id, result),
                    Ok(None) => {}
                    Err(error) => self.out.error(&id, &error),
                }
            }
            Ok(Incoming::Notification { method, params }) => self.notification(&method, params),
            Ok(Incoming::Response { id, result }) => self.on_response(&id, result),
        }
    }

    fn request(&mut self, id: &Value, method: &str, params: Value) -> Handled {
        match method {
            methods::INITIALIZE => {
                let request: InitializeRequest = parse(params)?;
                self.caps = request.client_capabilities;
                to_result(self.initialize_response())
            }
            methods::AUTHENTICATE => self.authenticate(params),
            methods::SESSION_NEW => self.session_new(id, params),
            methods::SESSION_LOAD => self.session_open(id, params, true),
            methods::SESSION_RESUME => self.session_open(id, params, false),
            methods::SESSION_CLOSE => {
                let request: SessionRef = parse(params)?;
                self.close(&request.session_id);
                to_result(Empty::default())
            }
            methods::SESSION_LIST => self.session_list(params),
            methods::SESSION_SET_MODE => {
                let request: SetModeRequest = parse(params)?;
                let mode = Value::String(request.mode_id);
                self.set_config(&request.session_id, config::MODE, &mode)?;
                to_result(Empty::default())
            }
            methods::SESSION_SET_CONFIG_OPTION => {
                let request: SetConfigOptionRequest = parse(params)?;
                let config_options =
                    self.set_config(&request.session_id, &request.config_id, &request.value)?;
                to_result(ConfigOptionsResponse { config_options })
            }
            methods::SESSION_PROMPT => self.prompt(id, params),
            _ => Err(RpcError::method_not_found(method)),
        }
    }

    /// 不认识的通知按规范忽略。
    fn notification(&mut self, method: &str, params: Value) {
        match method {
            methods::SESSION_CANCEL => {
                if let Ok(request) = parse::<SessionRef>(params) {
                    self.cancel(&request.session_id);
                }
            }
            methods::CANCEL_REQUEST => {
                if let Ok(request) = parse::<CancelRequest>(params) {
                    self.cancel_request(&request.request_id);
                }
            }
            _ => {}
        }
    }

    fn session_new(&mut self, id: &Value, params: Value) -> Handled {
        self.require_login()?;
        let request: NewSessionRequest = parse(params)?;
        if !Path::new(&request.cwd).is_absolute() {
            return Err(RpcError::invalid_params(t("tui:acp.cwdNotAbsolute")));
        }
        let place = Place::Register(Path::new(&request.cwd));
        let created =
            threads::create(&mut self.conn, place, None).map_err(|error| setup_error(&error))?;
        let opened = Opened {
            session_id: created.thread_id,
            mode: None,
            with_id: true,
        };
        self.register(id, opened, &request.mcp_servers)
    }

    /// `session/load`（回放全部历史再应答）和 `session/resume`（不回放）。
    fn session_open(&mut self, id: &Value, params: Value, load: bool) -> Handled {
        self.require_login()?;
        let request: LoadSessionRequest = parse(params)?;
        let mut query = json!({ fields::THREAD_ID: request.session_id });
        if !load {
            query[fields::LIMIT] = json!(RESUME_PROBE_LIMIT);
        }
        let history = match self.conn.call(bridge::THREADS_MESSAGES, query, None) {
            Ok(history) => history,
            Err(CallError::Remote(remote)) if remote.code == codes::NOT_FOUND => {
                return Err(RpcError::session_not_found(&request.session_id));
            }
            Err(error) => return Err(setup_error(&error)),
        };
        if load {
            for update in replay(&history[fields::SEGMENTS]) {
                self.notify(&request.session_id, update);
            }
        }
        let opened = Opened {
            session_id: request.session_id,
            mode: history[fields::MODE].as_str().map(str::to_owned),
            with_id: false,
        };
        self.register(id, opened, &request.mcp_servers)
    }

    /// 取模型目录、登记会话、应答；编辑器给了 MCP 时说明一次（应答之后发，IDE 才认得这个会话）。
    fn register(&mut self, id: &Value, opened: Opened, mcp_servers: &[Value]) -> Handled {
        let Opened {
            session_id,
            mode,
            with_id,
        } = opened;
        let params = json!({ fields::THREAD_ID: session_id });
        let models = self
            .conn
            .call(bridge::MODELS_LIST, params, None)
            .map_err(|error| setup_error(&error))?;
        let mut session = Session::new(mode.as_deref(), &models);
        self.catalog = models;
        // 同一会话再载入：在跑的一轮留着。
        if let Some(old) = self.sessions.remove(&session_id) {
            session.turn = old.turn;
            session.mcp_noticed = old.mcp_noticed;
        }
        let setup = SessionSetup {
            session_id: with_id.then(|| session_id.clone()),
            modes: session.modes(),
            config_options: session.config_options(&self.catalog),
        };
        let notice = !mcp_servers.is_empty() && !session.mcp_noticed;
        session.mcp_noticed |= notice;
        self.sessions.insert(session_id.clone(), session);
        self.out.result(id, setup);
        if notice {
            let title = t("tui:acp.mcpIgnored");
            eprintln!("[acp] {title}");
            if self.caps.notices() {
                let severity = NOTICE_INFO.to_owned();
                self.notify(&session_id, SessionUpdate::Notice { severity, title });
            }
        }
        Ok(None)
    }

    fn session_list(&mut self, params: Value) -> Handled {
        self.require_login()?;
        let ListSessionsRequest { cwd, cursor } = parse(params)?;
        let offset = session::parse_cursor(cursor.as_deref())?;
        let limit = json!({ fields::LIMIT: session::LIST_FETCH_MAX });
        let threads = self
            .conn
            .call(bridge::THREADS_LIST, limit, None)
            .map_err(|error| setup_error(&error))?;
        let workspaces = self
            .conn
            .call(bridge::WORKSPACES_LIST, json!({}), None)
            .map_err(|error| setup_error(&error))?;
        to_result(session::list_page(
            &threads,
            &workspaces,
            cwd.as_deref(),
            offset,
        ))
    }

    /// 改一项配置，回完整的配置项。改了模式另发 `current_mode_update` 和 `config_option_update`，
    /// 只用其中一套的 IDE 也能同步。
    fn set_config(
        &mut self,
        session_id: &str,
        config_id: &str,
        value: &Value,
    ) -> Result<Vec<ConfigOption>, RpcError> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| RpcError::session_not_found(session_id))?;
        let change = session::parse_change(session, &self.catalog, config_id, value)?;
        let mut model_reply = Value::Null;
        if let Change::Model(model) = &change {
            let params = json!({ fields::THREAD_ID: session_id, fields::MODEL: model });
            let reply = self.conn.call(bridge::THREAD_MODEL_SET, params, None);
            model_reply = reply.map_err(|error| setup_error(&error))?;
        }
        let Some(session) = self.sessions.get_mut(session_id) else {
            return Err(RpcError::session_not_found(session_id));
        };
        let mode_changed = matches!(change, Change::Mode(_));
        match change {
            Change::Mode(mode) => session.mode = mode,
            Change::Effort(effort) => session.effort = Some(effort),
            Change::Model(model) => {
                let actual = model_reply[fields::MODEL]
                    .as_str()
                    .map_or(model, str::to_owned);
                session.model = Some(actual);
                session.effort = model_reply[fields::EFFORT].as_str().map(str::to_owned);
            }
        }
        let options = session.config_options(&self.catalog);
        let current_mode_id = session.mode.clone();
        if mode_changed {
            self.notify(
                session_id,
                SessionUpdate::CurrentModeUpdate { current_mode_id },
            );
            let config_options = options.clone();
            self.notify(
                session_id,
                SessionUpdate::ConfigOptionUpdate { config_options },
            );
        }
        Ok(options)
    }
}

/// 要登记的会话。
struct Opened {
    session_id: String,
    /// 对话记下的模式（新建的为 `None`，按缺省）。
    mode: Option<String>,
    /// 应答里带不带 `sessionId`（只有 `session/new` 带）。
    with_id: bool,
}
