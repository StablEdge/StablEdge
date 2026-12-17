//! 远程 MCP OAuth 登录的服务层（方案 C O1，对齐稿 v2 §9.5）：终端桥调这里。
//!
//! - [`begin`]：在后台跑「发现 → 注册 → 开监听 → 拼授权页」，授权页备好就返回 [`FlowStarted`]；
//!   之后同一个后台任务继续等回调、换令牌、存钥匙串，了结经 `done` 报出（成功后关旧连接、清
//!   `needs_auth`，同设置页登录）。浏览器按 [`BrowserMode`] 开，开不了只降级成显示链接；
//! - [`complete_manual`]：纯终端下把浏览器地址栏里的回调地址交回来（校验同回环回调：host、port、
//!   path、state、`iss`），一次授权只收一次；
//! - [`cancel`]：只中止这一次（不误伤之后新发起的）；
//! - [`logout`] / [`status`]：同设置页。
//!
//! 设置页登录、新的终端登录、登出、账号切换都会经 `begin_login` / `abort_login*` 中止进行中的
//! 这一次：了结报 `LOCAL_MCP_CANCELLED`。state 只在宿主内存，对外只认 `flow_id`。

use super::super::codes::{McpResult, LOCAL_MCP_CANCELLED};
use super::super::constants_oauth::OAUTH_CALLBACK_TIMEOUT;
use super::super::types_oauth::McpOAuthStatus;
use super::super::McpService;
use super::failed;
use super::loopback::{parse_callback_url, Callback, Expect};
use crate::host::oauth_flow::{
    expires_at_ms, flow_channel, random_flow_id, BrowserMode, FlowFailure, FlowStarted, ManualError,
};
use futures_util::future::Abortable;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::sync::oneshot;

/// 一次进行中的终端登录：核对粘贴用的期望值与交粘贴的一端。
struct PendingLogin {
    server_id: String,
    seq: u64,
    redirect_uri: String,
    state: String,
    issuer: String,
    iss_required: bool,
    /// 交过一次就取走（一次授权只收一次粘贴）。
    manual: Option<oneshot::Sender<String>>,
}

/// 授权页备好时交回给 [`begin`] 的那部分。
struct Ready {
    url: String,
    redirect_uri: String,
}

static PENDING: LazyLock<Mutex<HashMap<String, PendingLogin>>> = LazyLock::new(Mutex::default);

fn pending() -> std::sync::MutexGuard<'static, HashMap<String, PendingLogin>> {
    PENDING.lock().expect("mcp oauth pending logins poisoned")
}

/// 发起一次终端登录：授权页备好（发现、注册都过了）才返回。
pub async fn begin(
    service: &Arc<McpService>,
    server_id: &str,
    mode: BrowserMode,
) -> McpResult<FlowStarted> {
    let vault = service.oauth_vault();
    let record = service.oauth_record(server_id).await?;
    let (seq, registration) = service.oauth.begin_login(server_id);
    let flow_id = random_flow_id();
    let (notifier, done) = flow_channel();
    let (ready_tx, ready_rx) = oneshot::channel::<McpResult<Ready>>();
    let (manual_tx, manual_rx) = oneshot::channel::<String>();
    let task_service = service.clone();
    let task_flow_id = flow_id.clone();
    let server = server_id.to_owned();
    crate::runtime::spawn_background(async move {
        let service = task_service;
        let flow = async {
            let prepared = match service.prepare_login(&record).await {
                Ok(prepared) => prepared,
                Err(error) => {
                    let _ = ready_tx.send(Err(error));
                    return None;
                }
            };
            pending().insert(
                task_flow_id.clone(),
                PendingLogin {
                    server_id: server.clone(),
                    seq,
                    redirect_uri: prepared.redirect_uri.clone(),
                    state: prepared.state.clone(),
                    issuer: prepared.discovered.issuer.clone(),
                    iss_required: prepared.iss_required(),
                    manual: Some(manual_tx),
                },
            );
            let ready = Ready {
                url: prepared.authorize_url.to_string(),
                redirect_uri: prepared.redirect_uri.clone(),
            };
            if ready_tx.send(Ok(ready)).is_err() {
                return None;
            }
            let manual = async { manual_rx.await.ok() };
            Some(
                service
                    .await_login(&vault, &record.id, prepared, manual)
                    .await,
            )
        };
        let outcome = Abortable::new(flow, registration).await;
        service.oauth.end_login(&server, seq);
        pending().remove(&task_flow_id);
        match outcome {
            Ok(Some(Ok(()))) => {
                tracing::info!(server_id = %server, "mcp oauth terminal sign-in completed");
                service.stop(&server, true).await;
                notifier.notify(Ok(()));
            }
            Ok(Some(Err(error))) => notifier.notify(Err(FlowFailure::new(error.code))),
            // 还没把授权页交出去就失败了：错误已经同步回给发起方。
            Ok(None) => {}
            Err(_aborted) => notifier.notify(Err(FlowFailure::new(LOCAL_MCP_CANCELLED))),
        }
    });
    let ready = match ready_rx.await {
        Ok(ready) => ready?,
        // 授权页备好之前就被中止（设置页又点了登录、登出、账号切换）。
        Err(_) => return Err(failed("authorize", "sign-in was cancelled")),
    };
    let browser_opened = mode.open_for_terminal(&ready.url);
    Ok(FlowStarted {
        flow_id,
        url: ready.url,
        redirect_uri: Some(ready.redirect_uri),
        user_code: None,
        expires_at_ms: expires_at_ms(OAUTH_CALLBACK_TIMEOUT),
        interval_secs: None,
        browser_opened,
        manual_paste: true,
        done,
    })
}

/// 判定粘回来的地址是不是这次登录的回调；拒绝授权（`error=…`）也算，了结时报失败。
fn accepts(login: &PendingLogin, callback_url: &str) -> bool {
    let expect = Expect {
        state: &login.state,
        issuer: &login.issuer,
        iss_required: login.iss_required,
    };
    matches!(
        parse_callback_url(callback_url, &login.redirect_uri, &expect),
        Callback::Code(_) | Callback::Denied(_)
    )
}

/// 把浏览器地址栏里的回调地址交回来。
pub fn complete_manual(flow_id: &str, callback_url: &str) -> Result<(), ManualError> {
    let mut pending = pending();
    let login = pending.get_mut(flow_id).ok_or(ManualError::NotFound)?;
    if !accepts(login, callback_url) {
        return Err(ManualError::Invalid);
    }
    let sender = login.manual.take().ok_or(ManualError::NotFound)?;
    sender
        .send(callback_url.trim().to_owned())
        .map_err(|_| ManualError::NotFound)
}

/// 取消一次终端登录；返回有没有这次登录。
pub fn cancel(service: &McpService, flow_id: &str) -> bool {
    let Some(login) = pending().remove(flow_id) else {
        return false;
    };
    service.oauth.abort_login_seq(&login.server_id, login.seq);
    true
}

/// 登出（同设置页）：中止进行中的登录、尽力吊销、删令牌。
pub async fn logout(service: &McpService, server_id: &str) -> McpResult<McpOAuthStatus> {
    service.oauth_logout(server_id).await
}

/// 登录状态（同设置页；不联网、不带令牌值）。
pub async fn status(service: &McpService, server_id: &str) -> McpResult<McpOAuthStatus> {
    service.oauth_status(server_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn login(state: &str) -> PendingLogin {
        PendingLogin {
            server_id: "srv".into(),
            seq: 7,
            redirect_uri: "http://127.0.0.1:40500/callback".into(),
            state: state.into(),
            issuer: "https://auth.example.com".into(),
            iss_required: false,
            manual: None,
        }
    }

    #[test]
    fn pasted_addresses_are_checked_against_the_pending_login() {
        let login = login("st-1");
        let base = "http://127.0.0.1:40500/callback";
        assert!(accepts(&login, &format!("{base}?code=c&state=st-1")));
        assert!(accepts(
            &login,
            &format!("{base}?error=access_denied&state=st-1")
        ));
        assert!(!accepts(&login, &format!("{base}?code=c&state=st-2")));
        assert!(!accepts(
            &login,
            "http://127.0.0.1:40501/callback?code=c&state=st-1"
        ));
    }

    #[test]
    fn manual_paste_is_taken_once_and_unknown_flows_are_not_found() {
        let flow_id = "flow-manual-once";
        let (sender, mut receiver) = oneshot::channel();
        let mut entry = login("st-9");
        entry.manual = Some(sender);
        pending().insert(flow_id.into(), entry);
        let pasted = "http://127.0.0.1:40500/callback?code=c&state=st-9";
        assert_eq!(
            complete_manual(flow_id, "http://127.0.0.1:40500/callback?code=c&state=x"),
            Err(ManualError::Invalid)
        );
        assert_eq!(complete_manual(flow_id, &format!(" {pasted} ")), Ok(()));
        assert_eq!(receiver.try_recv().as_deref(), Ok(pasted));
        assert_eq!(complete_manual(flow_id, pasted), Err(ManualError::NotFound));
        pending().remove(flow_id);
        assert_eq!(complete_manual(flow_id, pasted), Err(ManualError::NotFound));
    }
}
