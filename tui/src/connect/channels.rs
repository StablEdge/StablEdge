//! 连接中心的线上形状：`connect.overview`（宿主字段是 camelCase）、`channel.list`（各写操作也回它）、
//! `channel.peers.*` 的待审对象。只取界面要的字段，凭据本身宿主不给，只有「录没录」。

use serde_json::Value;

use super::{flag, strings, text};
use crate::protocol::connect::params;

/// 总览里的一个平台。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Platform {
    pub platform: String,
    pub category: String,
    pub available: bool,
    pub identities: Vec<String>,
    pub bindings: usize,
    pub read_failed: bool,
}

pub fn parse_overview(v: &Value) -> Vec<Platform> {
    let rows = v.get("platforms").and_then(Value::as_array);
    rows.map(|rows| {
        rows.iter()
            .map(|row| Platform {
                platform: text(row, "platform"),
                category: text(row, "category"),
                available: flag(row, "available"),
                identities: row
                    .get("identities")
                    .and_then(Value::as_array)
                    .map(|ids| ids.iter().map(|id| text(id, "displayName")).collect())
                    .unwrap_or_default(),
                bindings: row
                    .get("bindings")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len),
                read_failed: flag(row, "readFailed"),
            })
            .collect()
    })
    .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub provider: String,
    pub enabled: bool,
    pub permission: String,
    pub model_key: String,
    pub secret_present: bool,
    pub qr_login: bool,
    /// 收消息出的问题（错误码，原样显示）。
    pub inbound: Vec<String>,
}

/// 能新建的渠道。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Provider {
    pub slug: String,
    pub qr_login: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Connector {
    pub running: bool,
    pub state: String,
    pub error_code: String,
}

impl Connector {
    pub fn parse(v: &Value) -> Self {
        Self {
            running: flag(v, "running"),
            state: text(v, params::STATE),
            error_code: text(v, "error_code"),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Channels {
    pub enabled: bool,
    pub connector: Connector,
    pub accounts: Vec<Account>,
    pub providers: Vec<Provider>,
}

fn account_of(row: &Value) -> Account {
    Account {
        id: text(row, params::ACCOUNT_ID),
        provider: text(row, params::PROVIDER),
        enabled: flag(row, params::ENABLED),
        permission: text(row, params::PERMISSION),
        model_key: text(row, params::MODEL_KEY),
        secret_present: flag(row, "secret_present"),
        qr_login: flag(row, "qr_login"),
        inbound: strings(row, "inbound_status"),
    }
}

impl Channels {
    pub fn parse(v: &Value) -> Self {
        let rows = |key: &str| v.get(key).and_then(Value::as_array).cloned();
        Self {
            enabled: flag(v, params::ENABLED),
            connector: Connector::parse(v.get("connector").unwrap_or(&Value::Null)),
            accounts: rows("accounts")
                .unwrap_or_default()
                .iter()
                .map(account_of)
                .filter(|a| !a.id.is_empty())
                .collect(),
            providers: rows("providers")
                .unwrap_or_default()
                .iter()
                .map(|row| Provider {
                    slug: text(row, params::PROVIDER),
                    qr_login: flag(row, "qr_login"),
                })
                .filter(|p| !p.slug.is_empty())
                .collect(),
        }
    }
}

/// 名单外来敲门的会话（只有路由标识，没有消息正文）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Peer {
    pub provider: String,
    pub account_id: String,
    pub peer_id: String,
    pub peer_type: String,
    pub attempts: u64,
}

pub fn parse_peers(v: &Value) -> Vec<Peer> {
    v.get("peers")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|row| Peer {
                    provider: text(row, params::PROVIDER),
                    account_id: text(row, params::ACCOUNT_ID),
                    peer_id: text(row, params::PEER_ID),
                    peer_type: text(row, "peer_type"),
                    attempts: row.get("attempts").and_then(Value::as_u64).unwrap_or(0),
                })
                .filter(|p| !p.peer_id.is_empty())
                .collect()
        })
        .unwrap_or_default()
}
