//! 调本地模型核心的公共部分：经宿主 `me.config.request` 代调配置接口（非 2xx 折成 [`Failure`]）、
//! 写前现取 revision（同图形版 `meCoreApi.ts`：revision 是整份配置的，任何写入后都会变）、
//! 路径段编码、本应用写的 Key 引用、失败给人看的话。
//!
//! 页面只拿 [`Host`] 调宿主，单测用假宿主；所有调用都是同步的（同其它面板的 `App::call`）。

use serde_json::{json, Value};

use super::wire::{codes, fields as f, http, methods, params as p, routes, state};
use super::wire::{FIRST_KEY_SLOT, KEY_REF_PREFIX, KEY_REF_SEPARATOR};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;

pub use super::naming::{provider_name, suggest_model_id, suggest_provider_id};

/// 调宿主的口子（`App` 实现；单测换成假宿主）。
pub trait Host {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, RemoteError>;
}

/// 一次失败：核心回的非 2xx（`status` 是 HTTP 码），或宿主自己拒绝（`status` 为 0）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Failure {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl Failure {
    fn remote(error: RemoteError) -> Self {
        let message = error.to_string();
        Self {
            status: 0,
            code: error.code,
            message,
        }
    }

    /// 给人看的话：认得的码换成图形版同一句，宿主拒绝照原话，其余只带码（同 `meConfigErrorText.ts`）。
    pub fn text(&self) -> String {
        let key = match self.code.as_str() {
            codes::IN_USE => "settings:meCore.error.inUse",
            codes::REVISION_CONFLICT => "settings:meCore.error.revisionConflict",
            codes::NOT_FOUND => "settings:meCore.error.notFound",
            codes::CONFLICT => "settings:meCore.error.conflict",
            codes::INVALID | codes::VALIDATION => "settings:meCore.error.invalid",
            _ if self.status == 0 && !self.message.is_empty() => return self.message.clone(),
            "" => return t("settings:meCore.error.unknown"),
            code => return tf("settings:meCore.error.other", &[("code", code)]),
        };
        t(key)
    }
}

/// 代调一次配置接口：2xx 回 `body`，否则折成 [`Failure`]（码取核心错误体的 `error_code`）。
pub fn config(
    host: &mut dyn Host,
    method: &str,
    path: &str,
    query: Option<Value>,
    body: Option<Value>,
) -> Result<Value, Failure> {
    let params = json!({
        p::METHOD: method,
        p::PATH: path,
        p::QUERY: query.unwrap_or(Value::Null),
        p::BODY: body.unwrap_or(Value::Null),
    });
    let reply = host
        .call(methods::CONFIG_REQUEST, params)
        .map_err(Failure::remote)?;
    let status = reply[p::STATUS].as_u64().unwrap_or_default() as u16;
    let body = reply[p::BODY].clone();
    if (200..300).contains(&status) {
        return Ok(body);
    }
    Err(Failure {
        status,
        code: text(&body, f::ERROR_CODE).to_owned(),
        message: text(&body, f::MESSAGE).to_owned(),
    })
}

pub fn get(host: &mut dyn Host, path: &str) -> Result<Value, Failure> {
    config(host, http::GET, path, None, None)
}

pub fn post(host: &mut dyn Host, path: &str, body: Value) -> Result<Value, Failure> {
    config(host, http::POST, path, None, Some(body))
}

/// 列表接口的 `items`（形状不对当空）。
pub fn items(body: &Value) -> Vec<Value> {
    body[f::ITEMS].as_array().cloned().unwrap_or_default()
}

/// 先 GET 拿当前 revision，再 PATCH（revision 放请求体）。
pub fn patch(host: &mut dyn Host, path: &str, patch: Value) -> Result<Value, Failure> {
    let revision = get(host, path)?[f::REVISION].clone();
    let mut body = patch;
    body[f::REVISION] = revision;
    config(host, http::PATCH, path, None, Some(body))
}

/// 先 GET 拿当前 revision，再 DELETE（revision 放查询串）。
pub fn delete(host: &mut dyn Host, path: &str) -> Result<(), Failure> {
    let current = get(host, path)?;
    let query = json!({ f::REVISION: text(&current, f::REVISION) });
    config(host, http::DELETE, path, Some(query), None).map(|_| ())
}

/// 字符串字段，没有当空串。
pub fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 路径参数编码成一个路径段（同 `encodeURIComponent`：宿主白名单只认单段）。
pub fn seg(value: &str) -> String {
    const KEEP: &[u8] = b"-_.!~*'()";
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || KEEP.contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn provider_path(id: &str) -> String {
    format!("{}/{}", routes::PROVIDERS, seg(id))
}

pub fn keys_path(provider: &str) -> String {
    format!("{}/{}", provider_path(provider), routes::KEYS)
}

pub fn key_path(provider: &str, key_ref: &str) -> String {
    format!("{}/{}", keys_path(provider), seg(key_ref))
}

pub fn model_path(id: &str) -> String {
    format!("{}/{}", routes::MODELS, seg(id))
}

/// `keychain:<供应商>/<序号>`。
pub fn key_ref(provider: &str, slot: &str) -> String {
    format!("{KEY_REF_PREFIX}{provider}{KEY_REF_SEPARATOR}{slot}")
}

/// 本应用写的 Key 引用 → `(供应商, 序号)`；用户手写的别的引用为 `None`。
pub fn parse_key_ref(key_ref: &str) -> Option<(&str, &str)> {
    let rest = key_ref.strip_prefix(KEY_REF_PREFIX)?;
    let (provider, slot) = rest.split_once(KEY_REF_SEPARATOR)?;
    (!provider.is_empty() && !slot.is_empty()).then_some((provider, slot))
}

/// 这家供应商里本应用写的 Key 的最大序号 + 1（加一把 Key 用）。
pub fn next_slot(provider: &str, keys: &[Value]) -> String {
    keys.iter()
        .filter_map(|key| parse_key_ref(text(key, f::KEY_REF)))
        .filter(|(owner, _)| *owner == provider)
        .filter_map(|(_, slot)| slot.parse::<u64>().ok())
        .max()
        .map_or_else(|| FIRST_KEY_SLOT.to_owned(), |n| (n + 1).to_string())
}

/// Key 明文只走这一次（敏感方法）：写进系统凭据库。
pub fn key_set(
    host: &mut dyn Host,
    provider: &str,
    slot: &str,
    secret: &str,
) -> Result<(), Failure> {
    let params = json!({ p::PROVIDER: provider, p::SLOT: slot, p::SECRET: secret });
    host.call(methods::KEY_SET, params)
        .map(|_| ())
        .map_err(Failure::remote)
}

/// 删掉本应用写进凭据库的一把 Key（配置里的引用另删）。失败不报：下次同序号写入会覆盖。
pub fn key_delete(host: &mut dyn Host, provider: &str, slot: &str) {
    let _ = host.call(
        methods::KEY_DELETE,
        json!({ p::PROVIDER: provider, p::SLOT: slot }),
    );
}

/// 允许这把 Key 发往这个地址（地址取自核心，终端不推断）。
pub fn trust(host: &mut dyn Host, key_ref: &str, origin: &str) -> Result<(), Failure> {
    let params = json!({ p::KEY_REF: key_ref, p::ORIGINS: [origin] });
    host.call(methods::ORIGINS_TRUST, params)
        .map(|_| ())
        .map_err(Failure::remote)
}

/// 核心不在「就绪」时顶上那一行（就绪时 `None`）。
pub fn core_banner(status: &Value) -> Option<String> {
    Some(match text(status, state::FIELD) {
        state::READY => return None,
        state::RESTARTING => {
            let attempt = status[state::ATTEMPT].as_u64().unwrap_or(1).to_string();
            tf(
                "settings:meCore.status.restarting",
                &[("attempt", &attempt)],
            )
        }
        state::FAILED if text(status, state::CODE) == state::DB_TOO_NEW => {
            t("settings:meCore.status.dbTooNew")
        }
        state::FAILED => tf(
            "settings:meCore.status.failed",
            &[("message", text(status, state::MESSAGE))],
        ),
        _ => t("settings:meCore.status.starting"),
    })
}

/// 测试结果给人看的话（同 `meProviderStatus.ts::testResultText`）。
pub fn test_text(result: Result<Value, Failure>) -> String {
    let result = match result {
        Ok(result) => result,
        Err(failure) => {
            json!({ f::OK: false, f::ERROR: { f::CATEGORY: failure.code, f::MESSAGE: failure.message } })
        }
    };
    if result[f::OK].as_bool() == Some(true) {
        let ms = result[f::LATENCY_MS]
            .as_u64()
            .unwrap_or_default()
            .to_string();
        return tf("settings:meCore.provider.testOk", &[("ms", &ms)]);
    }
    let error = &result[f::ERROR];
    if text(error, f::CATEGORY) == codes::TEST_NOT_SUPPORTED {
        return t("settings:meCore.provider.testNotSupported");
    }
    let message = Some(text(error, f::MESSAGE))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| text(error, f::CATEGORY));
    tf(
        "settings:meCore.provider.testFailed",
        &[("message", message)],
    )
}
