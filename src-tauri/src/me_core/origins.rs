//! 宿主自己保管的两张地址表（对齐稿 v0.1 §9.3 第 3、5 条，桌面 §3.4）。
//!
//! - **Key 的来源信任表**：每把 Key（`key_ref`）允许发往哪些 origin。用户在确认卡片上点「允许」、
//!   或保存 Key 时按组件报的生效地址登记（D10）。
//! - **本机服务源地址表**：不带 Key 的请求允许发往哪些 origin（本机、局域网模型服务）。
//!   用户在模型配置页保存服务商、或添加时填了地址点「连接」时，按它的 `base_url` 登记；
//!   随包本机预设的默认地址不用登记（出口按 me-data 认）。
//!
//! 两张表都只由宿主读写，放在 `<user_root>/me-core/` 根下（Agent 不可写）；不放在 MH 的配置里，
//! 否则 sidecar 自己就能给 Key 加一个新去处。出口代填层（`net.upstream`）按这两张表放行。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::channel::{self, METHOD_CONFIG_REQUEST};
use super::secrets::parse_key_ref;
use super::types::MeKeyOrigins;
use crate::commands::error::{CommandResult, SerializableError};

const STORE_FILE: &str = "host-origins.json";
const STORE_VERSION: u32 = 1;
/// 一次登记或撤销的地址个数上限（和原来组件接口的 1～20 个一致）。
const MAX_ORIGINS_PER_CALL: usize = 20;
/// 每把 Key、本机服务表各自最多存多少个地址，防止表无限长。
const MAX_ORIGINS_PER_LIST: usize = 64;

const ERR_INVALID: &str = "ME_KEY_ORIGINS_INVALID";
const ERR_STORE: &str = "ME_KEY_ORIGINS_STORE_FAILED";
const ERR_TRUST_FAILED: &str = "ME_CORE_ORIGIN_TRUST_FAILED";

/// 读状态这一步只是顺手登记地址，给个短超时。
const STATUS_TIMEOUT: Duration = Duration::from_secs(10);
const ROUTE_CONFIG_STATUS: &str = "/v1/config/status";

/// 读改写整份文件时串行（文件很小，同步 IO 即可）。
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
pub(super) struct Store {
    version: u32,
    #[serde(default)]
    pub(super) keys: BTreeMap<String, BTreeSet<String>>,
    #[serde(default)]
    pub(super) local: BTreeSet<String>,
}

pub(super) fn store_path(me_core_dir: &Path) -> PathBuf {
    me_core_dir.join(STORE_FILE)
}

/// 规范化成 origin（`scheme://host[:port]`，默认端口省略）。信任表登记和出口放行判断必须用同一个
/// 函数，所以直接用通用层的实现（只认 http / https，不许带用户名密码，可以直接传 `base_url`）。
pub(crate) use crate::sidecar::upstream::origin::normalize as normalize_origin;

fn invalid(message: &str) -> SerializableError {
    SerializableError::new(ERR_INVALID, message)
}

fn store_error(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::internal(ERR_STORE, error.to_string())
}

/// 校验一次调用里的地址：1～20 个，每个都能规范化。
fn normalize_all(origins: &[String]) -> CommandResult<BTreeSet<String>> {
    if origins.is_empty() || origins.len() > MAX_ORIGINS_PER_CALL {
        return Err(invalid("give 1 to 20 origins"));
    }
    origins
        .iter()
        .map(|origin| normalize_origin(origin).ok_or_else(|| invalid("origin is not http(s)")))
        .collect()
}

fn check_key_ref(key_ref: &str) -> CommandResult<()> {
    parse_key_ref(key_ref)
        .map(|_| ())
        .ok_or_else(|| invalid("key_ref is not keychain:<provider>/<slot>"))
}

/// 文件不存在 = 空表；内容坏了或版本不认识就报错，不当成空表覆盖掉（免得丢用户的确认）。
fn load(path: &Path) -> CommandResult<Store> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Store {
                version: STORE_VERSION,
                ..Store::default()
            })
        }
        Err(error) => return Err(store_error(error)),
    };
    let store: Store = serde_json::from_str(&text).map_err(store_error)?;
    if store.version != STORE_VERSION {
        return Err(store_error(format!("unknown version {}", store.version)));
    }
    Ok(store)
}

fn save(path: &Path, store: &Store) -> CommandResult<()> {
    crate::storage::json_store::write_json_pretty(path, store).map_err(store_error)
}

fn update<T>(path: &Path, change: impl FnOnce(&mut Store) -> CommandResult<T>) -> CommandResult<T> {
    let _guard = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let mut store = load(path)?;
    let result = change(&mut store)?;
    save(path, &store)?;
    Ok(result)
}

fn listed(store: &Store) -> Vec<MeKeyOrigins> {
    store
        .keys
        .iter()
        .filter(|(_, origins)| !origins.is_empty())
        .map(|(key_ref, origins)| MeKeyOrigins {
            key_ref: key_ref.clone(),
            origins: origins.iter().cloned().collect(),
        })
        .collect()
}

/// 整份表（出口放行判断用，见 `upstream_policy`）。
pub(super) fn snapshot(path: &Path) -> CommandResult<Store> {
    let _guard = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    load(path)
}

/// 全部 Key 的信任地址。
pub(super) fn list(path: &Path) -> CommandResult<Vec<MeKeyOrigins>> {
    snapshot(path).map(|store| listed(&store))
}

/// 允许这把 Key 发往这些地址（幂等），返回它现在的全部信任地址。
pub(super) fn trust(path: &Path, key_ref: &str, origins: &[String]) -> CommandResult<Vec<String>> {
    check_key_ref(key_ref)?;
    let origins = normalize_all(origins)?;
    update(path, |store| {
        let entry = store.keys.entry(key_ref.to_owned()).or_default();
        entry.extend(origins);
        if entry.len() > MAX_ORIGINS_PER_LIST {
            return Err(invalid("too many origins for one key"));
        }
        Ok(entry.iter().cloned().collect())
    })
}

/// 撤销这把 Key 的这些地址（不存在的忽略），返回剩下的。
pub(super) fn untrust(
    path: &Path,
    key_ref: &str,
    origins: &[String],
) -> CommandResult<Vec<String>> {
    check_key_ref(key_ref)?;
    let origins = normalize_all(origins)?;
    update(path, |store| {
        let remaining: Vec<String> = match store.keys.get_mut(key_ref) {
            Some(entry) => {
                entry.retain(|origin| !origins.contains(origin));
                entry.iter().cloned().collect()
            }
            None => Vec::new(),
        };
        if remaining.is_empty() {
            store.keys.remove(key_ref);
        }
        Ok(remaining)
    })
}

/// 删 Key 时连同它的信任地址一起删。
pub(super) fn forget_key(path: &Path, key_ref: &str) -> CommandResult<()> {
    update(path, |store| {
        store.keys.remove(key_ref);
        Ok(())
    })
}

/// 登记一个本机服务地址（`base_url` 不是合法地址就不记）。表满了就不再加，只记日志。
fn register_local(path: &Path, base_url: Option<&Value>) {
    let Some(origin) = base_url.and_then(Value::as_str).and_then(normalize_origin) else {
        return;
    };
    let result = update(path, |store| {
        if store.local.len() >= MAX_ORIGINS_PER_LIST && !store.local.contains(&origin) {
            tracing::warn!("[me-core] local origin table is full; not registering");
            return Ok(());
        }
        store.local.insert(origin);
        Ok(())
    });
    if let Err(error) = result {
        tracing::warn!(code = %error.code, "[me-core] local origin was not registered");
    }
}

/// 配置代调成功后看一眼：保存服务商（新建或改）时带了 `config.base_url`，就把它的 origin
/// 记进本机服务源地址表。用户这一步保存就算确认（桌面 §3.4）。字段名是 MH 配置结构里的通用字段，
/// 不认供应商。
pub(super) fn after_config_write(
    path: &Path,
    method: &str,
    route: &str,
    body: Option<&Value>,
    status: u16,
) {
    const PROVIDERS: &str = "/v1/config/providers";
    let saves_provider = (method == "POST" && route == PROVIDERS)
        || (method == "PATCH"
            && route
                .strip_prefix(PROVIDERS)
                .and_then(|rest| rest.strip_prefix('/'))
                .is_some_and(|id| !id.is_empty() && !id.contains('/')));
    if saves_provider && (200..300).contains(&status) {
        register_local(path, body.and_then(|body| body.pointer("/config/base_url")));
    }
}

/// 配置代调转发之前看一眼：用户在添加流程里填了地址、保存前先点「连接」（草稿的模型发现，
/// 请求体顶层带 `base_url`），就先把它的 origin 记进本机服务表，否则这次发现会被出口拒掉。
/// 用户点「连接」就算确认，和保存同一口径；放行范围仍由通用层按回环、私网把关。
pub(super) fn before_config_request(path: &Path, method: &str, route: &str, body: Option<&Value>) {
    if method == "POST" && route == "/v1/config/model-discovery" {
        register_local(path, body.and_then(|body| body.get("base_url")));
    }
}

#[derive(Deserialize)]
struct StatusBody {
    #[serde(default)]
    providers: Vec<ProviderStatus>,
}

#[derive(Deserialize)]
struct ProviderStatus {
    id: String,
    #[serde(default)]
    effective_origin: Option<String>,
}

/// status 正文里 `provider` 这个供应商的生效地址；正文不是预期形状时为 `None`。
fn effective_origin(status: Value, provider: &str) -> Option<String> {
    let body: StatusBody = serde_json::from_value(status).ok()?;
    body.providers
        .into_iter()
        .find(|item| item.id == provider)
        .and_then(|item| item.effective_origin)
        .filter(|origin| !origin.trim().is_empty())
}

/// D10：保存 Key 后，按组件报的生效地址（官方默认地址或用户填的 base_url）登记给这把 Key。
/// 地址不由宿主推断。尽力而为：组件没接上、找不到同名供应商或没有地址时什么都不做，
/// 界面在 `pending_trust` 时另有「信任这个地址」入口。返回是否登记了。
pub(super) async fn trust_effective_origin(
    path: &Path,
    provider: &str,
    key_ref: &str,
) -> Result<bool, &'static str> {
    if !channel::is_ready() {
        return Ok(false);
    }
    let params = json!({"method": "GET", "path": ROUTE_CONFIG_STATUS, "query": null, "body": null, "locale": null});
    let reply = channel::call(METHOD_CONFIG_REQUEST, params, None, STATUS_TIMEOUT)
        .await
        .map_err(|_| ERR_TRUST_FAILED)?;
    let ok = reply
        .get("status")
        .and_then(Value::as_u64)
        .is_some_and(|status| (200..300).contains(&status));
    if !ok {
        return Ok(false);
    }
    let Some(origin) = reply
        .get("body")
        .cloned()
        .and_then(|body| effective_origin(body, provider))
    else {
        return Ok(false);
    };
    trust(path, key_ref, &[origin])
        .map(|_| true)
        .map_err(|_| ERR_TRUST_FAILED)
}

#[cfg(test)]
#[path = "origins_tests.rs"]
mod tests;
