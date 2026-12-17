//! 授权 flow 归哪条桥连接（对齐稿 v2 §9.5「桌面 17:3x」第 1 条）：服务层不知道连接，这里按
//! `flow_id` 记发起的连接。
//!
//! - [`track`]：发起成功后登记，后台等服务层报了结，只推给发起的那条连接
//!   （`<领域>.oauth.completed`，不广播）；服务层丢掉了结的一端（被顶掉、账号切换清空）按
//!   [`codes::OAUTH_FLOW_NOT_FOUND`] 报；
//! - [`owned_by`] / [`take`]：`complete_manual` / `cancel` 只认本连接发起的，别的连接当不存在；
//!   取消时先摘掉登记，之后不再推 `completed`；
//! - [`take_all`]：连接断开时摘掉它发起的全部 flow，由 [`super::oauth`] 逐个调服务层取消。
//!
//! 线上形状（`flow_view`）也在这里：四类授权的发起结果共用一个写法。

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, Weak};

use serde_json::{json, Map, Value};

use super::connection::Connection;
use super::oauth_text;
use super::protocol::{codes, events};
use crate::host::oauth_flow::{FlowDone, FlowFailure, FlowStarted};

/// 授权的四类对象。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Domain {
    Plugin,
    Mcp,
    Forge,
    Cli,
}

impl Domain {
    fn completed_event(self) -> &'static str {
        match self {
            Self::Plugin => events::PLUGIN_OAUTH_COMPLETED,
            Self::Mcp => events::MCP_OAUTH_COMPLETED,
            Self::Forge => events::FORGE_OAUTH_COMPLETED,
            Self::Cli => events::CLI_OAUTH_COMPLETED,
        }
    }

    /// 设备码类（forge、CLI）：给验证地址，能要二维码；loopback 类（插件、MCP）给授权页。
    fn device_code(self) -> bool {
        matches!(self, Self::Forge | Self::Cli)
    }
}

struct Entry {
    domain: Domain,
    owner: Weak<Connection>,
}

static FLOWS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Mutex::default);

fn flows() -> MutexGuard<'static, HashMap<String, Entry>> {
    FLOWS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn is_owner(entry: &Entry, conn: &Arc<Connection>) -> bool {
    std::ptr::eq(entry.owner.as_ptr(), Arc::as_ptr(conn))
}

/// 发起结果的线上形状，和等了结的一端。`qr`：请求带了 `qr: true`，只对设备码类生效
/// （loopback 的授权页太长，扫了也只会跳到手机自己的 127.0.0.1）。
pub(super) fn flow_view(domain: Domain, flow: FlowStarted, qr: bool) -> (Value, FlowDone) {
    let FlowStarted {
        flow_id,
        url,
        redirect_uri,
        user_code,
        expires_at_ms,
        interval_secs,
        browser_opened,
        manual_paste,
        done,
    } = flow;
    let mut view = json!({
        "flow_id": flow_id,
        "expires_at": expires_at_ms,
        "browser_opened": browser_opened,
        "manual_paste": manual_paste,
    });
    let url_field = if domain.device_code() {
        "verification_url"
    } else {
        "authorization_url"
    };
    if let Some(redirect_uri) = redirect_uri {
        view["redirect_uri"] = Value::from(redirect_uri);
    }
    if let Some(user_code) = user_code {
        view["user_code"] = Value::from(user_code);
    }
    if let Some(interval) = interval_secs {
        view["interval"] = Value::from(interval);
    }
    if qr && domain.device_code() {
        if let Ok(modules) = crate::qr::render_modules(&url) {
            view["qr_modules"] = json!(modules);
        }
    }
    view[url_field] = Value::from(url);
    (view, done)
}

/// 登记一次授权并在后台等了结；`target` 是推送里带的授权对象（`plugin_id` 等）。
pub(super) fn track(
    conn: &Arc<Connection>,
    domain: Domain,
    flow_id: &str,
    target: Map<String, Value>,
    done: FlowDone,
) {
    let entry = Entry {
        domain,
        owner: Arc::downgrade(conn),
    };
    flows().insert(flow_id.to_owned(), entry);
    let flow_id = flow_id.to_owned();
    crate::runtime::spawn_background(async move {
        let outcome = done
            .await
            .unwrap_or_else(|_| Err(FlowFailure::new(codes::OAUTH_FLOW_NOT_FOUND)));
        // 已被取消或连接断开时摘掉了：不推。
        let Some(entry) = flows().remove(&flow_id) else {
            return;
        };
        if let Some(conn) = entry.owner.upgrade() {
            let data = completed_data(&flow_id, target, outcome.map_err(|f| f.code));
            conn.push_event(domain.completed_event(), data);
        }
    });
}

/// `*.oauth.completed` 的 `data`：`{flow_id, <授权对象>, ok, error_code?, message?, message_key?, params?}`。
fn completed_data(flow_id: &str, target: Map<String, Value>, outcome: Result<(), String>) -> Value {
    let mut data = target;
    data.insert("flow_id".into(), Value::from(flow_id));
    data.insert("ok".into(), Value::from(outcome.is_ok()));
    if let Err(code) = outcome {
        data.extend(oauth_text::failure_fields(&code));
    }
    Value::Object(data)
}

/// 这次授权是不是本连接发起的这一类。
pub(super) fn owned_by(conn: &Arc<Connection>, domain: Domain, flow_id: &str) -> bool {
    flows()
        .get(flow_id)
        .is_some_and(|entry| entry.domain == domain && is_owner(entry, conn))
}

/// 摘掉本连接发起的这一次（取消用）；不是本连接的、类不对的不动，返回 `false`。
pub(super) fn take(conn: &Arc<Connection>, domain: Domain, flow_id: &str) -> bool {
    let mut flows = flows();
    let owned = flows
        .get(flow_id)
        .is_some_and(|entry| entry.domain == domain && is_owner(entry, conn));
    if owned {
        flows.remove(flow_id);
    }
    owned
}

/// 摘掉本连接发起的全部（断开时用）：`(flow_id, 类)`。
pub(super) fn take_all(conn: &Arc<Connection>) -> Vec<(String, Domain)> {
    let mut flows = flows();
    let ids: Vec<String> = flows
        .iter()
        .filter(|(_, entry)| is_owner(entry, conn))
        .map(|(flow_id, _)| flow_id.clone())
        .collect();
    ids.into_iter()
        .filter_map(|flow_id| {
            let entry = flows.remove(&flow_id)?;
            Some((flow_id, entry.domain))
        })
        .collect()
}

#[cfg(test)]
#[path = "oauth_flows_tests.rs"]
mod tests;
