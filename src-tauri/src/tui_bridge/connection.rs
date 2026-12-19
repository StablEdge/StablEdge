//! 一条客户端连接：先认 token，再逐行读请求、并发分派，应答与推送共用一个写队列。
//!
//! 请求并发处理：`turn.send` 起一轮就返回，但审批、回答问题、中止要在这一轮跑的时候
//! 进来，串行处理就会互相卡住。连接断开时中止它起的所有轮次——没人看着的轮次留着，
//! 只会让审批卡一直等到超时。
//!
//! 密钥不留痕（K-ZERO）：请求行读进会清零的缓冲（[`super::line_reader`]）；敏感方法
//! （[`super::protocol_secret`]）分派完把 `params` 里的字符串清零再释放，没认证的 `hello` 也一样。

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::sync::mpsc;

use super::account_gate::{self, PendingLogin};
use super::line_reader::{Frame, LineReader};
use super::locale::UI_LOCALE_FIELD;
use super::protocol::delivery::methods as delivery_methods;
use super::protocol::{
    codes, event_line, methods, mobile_methods, reply_line, BridgeResult, Request, MAX_LINE_BYTES,
    MIN_CLIENT_PROTOCOL_VERSION, PROTOCOL_VERSION,
};
use super::protocol_secret::scrub_request;
use super::self_check::HELLO_FIELD as SELF_CHECK_FIELD;
use super::thread_sync::HELLO_FIELD as THREADS_CHANGED_FIELD;
use super::version::{MIN_CLIENT_VERSION_FIELD, PROTOCOL_VERSION_FIELD};
use super::{
    broadcast, capabilities, conn_account, delivery, focus, harness, host_caps, host_shutdown,
    locale, mobile, models, oauth, routes, runtime_caps, team_notify, text, threads, turn,
    turn_hitl, update_policy, version, workspace, LOG_TARGET,
};

/// `hello.embedded`：1.7.0 起恒为 false（终端版不再在自己进程里起宿主），字段留给老客户端。
const EMBEDDED_HOST_RETIRED: bool = false;

/// 一条已认证连接的共享状态。
pub(super) struct Connection {
    out: mpsc::UnboundedSender<String>,
    /// 多企业账号登录到一半：等客户端选企业（StablEdge Me 没有登录，恒为空）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub pending_login: tokio::sync::Mutex<Option<PendingLogin>>,
    /// 这条连接起的、还没结束的轮次（stream id）。
    turns: Mutex<HashSet<String>>,
    /// 账号与密钥入口（t1b）：客户端版本、挂起的改密登录、密钥卡登记表。
    pub account: conn_account::ConnAccount,
    /// 这条连接各轮登记的确认卡（见 [`super::confirm`]）。
    pub cards: Mutex<crate::confirm_cards::Cards>,
}

impl Connection {
    pub fn push_event(&self, event: &str, data: Value) {
        let _ = self.out.send(event_line(event, data));
    }

    pub fn own_turn(&self, stream_id: &str) {
        self.turns_guard().insert(stream_id.to_owned());
    }

    pub fn release_turn(&self, stream_id: &str) {
        self.turns_guard().remove(stream_id);
    }

    fn owned_turns(&self) -> Vec<String> {
        self.turns_guard().iter().cloned().collect()
    }

    fn turns_guard(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.turns.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
impl Connection {
    /// 单测用：一条不接 socket 的连接，推送行从返回的接收端读。
    pub(super) fn detached() -> (Arc<Self>, mpsc::UnboundedReceiver<String>) {
        let (out, rx) = mpsc::unbounded_channel();
        let conn = Arc::new(Self {
            out,
            pending_login: tokio::sync::Mutex::new(None),
            turns: Mutex::new(HashSet::new()),
            account: conn_account::ConnAccount::default(),
            cards: Mutex::new(Default::default()),
        });
        (conn, rx)
    }
}

/// 逐字节比较、不提前返回：不让响应时间泄露 token 前缀对了几位。
fn token_matches(expected: &str, given: &str) -> bool {
    let (a, b) = (expected.as_bytes(), given.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub(super) async fn run(stream: TcpStream, token: String) {
    let (read, mut write) = stream.into_split();
    let (out, mut out_rx) = mpsc::unbounded_channel::<String>();
    let writer = crate::runtime::spawn_background(async move {
        while let Some(mut line) = out_rx.recv().await {
            line.push('\n');
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let conn = Arc::new(Connection {
        out,
        pending_login: tokio::sync::Mutex::new(None),
        turns: Mutex::new(HashSet::new()),
        account: conn_account::ConnAccount::default(),
        cards: Mutex::new(Default::default()),
    });
    let mut lines = LineReader::new(read);
    let mut authenticated = false;
    // 认证后才订阅广播；断开时停掉，免得转发任务拿着写队列不放。
    let mut forwarder = None;
    loop {
        // 超长行当客户端坏了断开（同原来的做法）。
        let line = match lines.next(MAX_LINE_BYTES).await {
            Frame::Line(line) => line,
            Frame::TooLong | Frame::Closed => break,
        };
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let mut request = match serde_json::from_slice::<Request>(&line) {
            Ok(request) => request,
            Err(error) => {
                let detail = error.to_string();
                let reply = Err(text::localized(
                    codes::BAD_REQUEST,
                    text::keys::BAD_JSON,
                    &[("error", &detail)],
                ));
                let _ = conn.out.send(reply_line(0, &reply));
                continue;
            }
        };
        if !authenticated {
            let given = request
                .params
                .get("token")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if request.method != methods::HELLO || !token_matches(&token, given) {
                let reply = Err(text::localized(
                    codes::UNAUTHORIZED,
                    text::keys::BAD_TOKEN,
                    &[],
                ));
                let _ = conn.out.send(reply_line(request.id, &reply));
                scrub_request(&mut request);
                break;
            }
            // 版本谈不拢：回错误（带两个版本号）后断开，不进已认证状态。
            if let Err(error) = version::negotiate(&request.params) {
                let _ = conn.out.send(reply_line(request.id, &Err(error)));
                scrub_request(&mut request);
                break;
            }
            conn.account.set_client(version::reported(&request.params));
            // 自制 GUI 壳报的名字和版本（1.8.0 起）：只记日志，排查时知道连上来的是谁。
            if let Some((client_name, client_version)) = version::client_info(&request.params) {
                tracing::info!(
                    target: LOG_TARGET,
                    client_name = %client_name,
                    client_version = %client_version,
                    "tui bridge client identified"
                );
            }
            authenticated = true;
            conn_account::on_hello();
            let rx = broadcast::subscribe();
            let out = conn.out.clone();
            forwarder = Some(crate::runtime::spawn_background(broadcast::forward(
                rx, out,
            )));
        }
        let conn = conn.clone();
        crate::runtime::spawn_background(async move {
            let id = request.id;
            let reply = dispatch(&conn, request).await;
            let _ = conn.out.send(reply_line(id, &reply));
        });
    }
    // 先停专注（不再自动起新轮），再取消它发起的授权、中止还在跑的轮次。
    focus::on_disconnect(&conn);
    oauth::on_disconnect(&conn).await;
    conn_account::on_disconnect(&conn).await;
    for stream_id in conn.owned_turns() {
        turn_hitl::abort_stream(&stream_id).await;
    }
    tracing::info!(target: LOG_TARGET, "tui client disconnected");
    if let Some(forwarder) = forwarder {
        forwarder.abort();
    }
    drop(conn);
    let _ = writer.await;
}

/// 分派一条请求。请求按值拿进来、在这里释放：敏感方法分派完先把 `params` 清零（K-ZERO），
/// 加带密钥的方法只往 `protocol_secret.rs` 的表里加一行，不用改这里。
async fn dispatch(conn: &Arc<Connection>, mut request: Request) -> BridgeResult {
    let reply = route(conn, &request.method, &request.params).await;
    scrub_request(&mut request);
    reply
}

async fn route(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    // 按方法族分派的先问（授权、设置、管理面、专注……）；新支加在 [`routes`]，不改这里。
    if let Some(reply) = routes::dispatch(conn, method, params).await {
        return reply;
    }
    match method {
        methods::HELLO => Ok(json!({
            PROTOCOL_VERSION_FIELD: PROTOCOL_VERSION,
            MIN_CLIENT_VERSION_FIELD: MIN_CLIENT_PROTOCOL_VERSION,
            "app_version": env!("CARGO_PKG_VERSION"),
            "headless": super::headless_requested(),
            "embedded": EMBEDDED_HOST_RETIRED,
            SELF_CHECK_FIELD: super::is_self_check(),
            "auth": account_gate::status().await,
            "home": workspace::home_status(),
            "update": update_policy::current(),
            "login": account_gate::login_hello(),
            "focus": focus::capabilities_cached().await,
            "mobile": mobile::hello().await,
            "host": runtime_caps::hello_host(host_caps::hello_host()).await,
            THREADS_CHANGED_FIELD: true,
            UI_LOCALE_FIELD: locale::current(),
            (version::flavor_info::FLAVOR_FIELD): version::flavor_info::hello(),
        })),
        methods::AUTH_STATUS => Ok(account_gate::status().await),
        // `auth.login` / `auth.select_company` 在 `routes` 里经登记点分派。
        methods::AUTH_LOGOUT => account_gate::logout(conn).await,
        methods::THREADS_LIST => threads::list(params).await,
        methods::THREADS_CREATE => threads::create(params).await,
        methods::THREADS_MESSAGES => threads::messages(params).await,
        methods::WORKSPACES_LIST => threads::workspaces(params).await,
        methods::WORKSPACES_OPEN => workspace::open(params).await,
        methods::HOME_SET => workspace::set_home(params).await,
        methods::MODELS_LIST => models::list(params).await,
        methods::THREAD_MODEL_SET => models::set_model(params).await,
        methods::TURN_SEND => {
            update_policy::guard_send()?;
            turn::send(conn, params).await
        }
        methods::TURN_APPROVE => turn_hitl::approve(params).await,
        methods::TURN_ANSWER => turn_hitl::answer(conn, params).await,
        methods::TURN_ABORT => turn_hitl::abort(params).await,
        methods::CHANGES_LIST => super::turn_changes::changes(params).await,
        delivery_methods::STATUS => delivery::status(),
        delivery_methods::WATCH => delivery::watch(conn, params),
        methods::CAPABILITIES_LIST => {
            let mut list = capabilities::list(params).await?;
            list["focus"] = focus::capabilities_cached().await;
            Ok(list)
        }
        methods::HARNESS_ACTIVE => harness::active(params).await,
        methods::HARNESS_ABANDON => harness::abandon(params).await,
        mobile_methods::MOBILE_STATUS => mobile::status().await,
        mobile_methods::MOBILE_SET_ENABLED => mobile::set_enabled(params).await,
        mobile_methods::MOBILE_BETA_SET => mobile::beta_set(params).await,
        mobile_methods::MOBILE_PAIR_START => mobile::pair_start().await,
        mobile_methods::MOBILE_PAIR_CANCEL => mobile::pair_cancel().await,
        mobile_methods::MOBILE_DEVICES_REVOKE => mobile::revoke(params).await,
        mobile_methods::MOBILE_PAIR_DECIDE => mobile::pair_decide(params),
        mobile_methods::MOBILE_RELAY_SET => mobile::relay_set(params).await,
        mobile_methods::MOBILE_SAFETY_KEY_DECIDE => mobile::safety_key_decide(params).await,
        mobile_methods::MOBILE_DEVICES_SAFETY_SET => mobile::device_safety_set(params).await,
        methods::HOST_SHUTDOWN => host_shutdown::handle(),
        m if team_notify::handles(m) => team_notify::dispatch(m, params).await,
        other => Err(text::localized(
            codes::UNKNOWN_METHOD,
            text::keys::UNKNOWN_METHOD,
            &[("method", other)],
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::token_matches;

    #[test]
    fn token_compare_requires_exact_match() {
        assert!(token_matches("abc", "abc"));
        assert!(!token_matches("abc", "abd"));
        assert!(!token_matches("abc", "ab"));
        assert!(!token_matches("abc", ""));
    }
}
