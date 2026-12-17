//! 宿主代调 MH 组件的配置接口（总对齐稿 v0.3 §4.4「D3b 命令设计」第 5 条；组件化后见对齐稿 v0.1 §9.2）。
//!
//! 模型目录、配置文档、插件信任、用量都经这里转给 sidecar 里的 MH 组件（管道方法
//! `me.config.request`）。路径白名单写死在宿主，不在白名单里的一律拒绝；Key 的增删只走专用命令
//! （只写钥匙串），Key 的来源地址信任由宿主自己管（`origins`），都不经这里。

use std::time::Duration;

use serde_json::{json, Value};

use super::channel::{self, ChannelError, METHOD_CONFIG_REQUEST};
use super::secrets::parse_key_ref;
use super::types::{MeCoreConfigRequest, MeCoreConfigResponse};

const ERR_ROUTE_NOT_ALLOWED: &str = "ME_CORE_ROUTE_NOT_ALLOWED";
const ERR_BAD_REPLY: &str = "ME_CORE_BAD_REPLY";
/// 一次配置代调的上限（拉模型列表、连通性测试要等上游，和原来的 HTTP 超时同量级再放宽）。
const CONFIG_TIMEOUT: Duration = Duration::from_secs(60);

/// 白名单里代表「一个路径段」的占位。
const PARAM: &str = "{}";
/// 供应商下的一把 Key；第 6 段是编码后的 `key_ref`。
const PROVIDER_KEY_ROUTE: &str = "/v1/config/providers/{}/keys/{}";
/// 单测一把 Key（body `{model_id?}`，MH 12-07 定）；第 6 段是编码后的 `key_ref`。
const PROVIDER_KEY_TEST_ROUTE: &str = "/v1/config/providers/{}/keys/{}/test";
/// 占位段解码后必须是 `key_ref` 的路由，及该段在 `split('/')` 里的下标。
const KEY_REF_ROUTES: &[(&str, usize)] = &[(PROVIDER_KEY_ROUTE, 6), (PROVIDER_KEY_TEST_ROUTE, 6)];

/// 接口形状见 MH 核心节 §3.4、§4.6「接口形状（12-05 定）」。核心还没做的接口回 404，界面当「还没有」处理。
/// 按资源写：POST 新建、PATCH 局部改（body 带 revision）、DELETE 带 `?revision=`；`dry_run` / `revision` 走 query。
const ALLOWED: &[(&str, &str)] = &[
    ("GET", "/v1/config/document"),
    ("PUT", "/v1/config/document"),
    ("GET", "/v1/config/status"),
    // 单模型生效视图（MH 核心节 §3.5，Q-554b）：记忆维护调用前读，只读、不带密钥原文。
    ("GET", "/v1/config/effective/models/{}"),
    ("POST", "/v1/config/reload"),
    ("GET", "/v1/config/plugins"),
    ("POST", "/v1/config/plugins/{}/trust"),
    ("DELETE", "/v1/config/plugins/{}/trust"),
    ("POST", "/v1/config/plugins/{}/rollback"),
    ("POST", "/v1/config/plugins/fork"),
    ("GET", "/v1/config/providers"),
    ("POST", "/v1/config/providers"),
    ("GET", "/v1/config/providers/{}"),
    ("PATCH", "/v1/config/providers/{}"),
    ("DELETE", "/v1/config/providers/{}"),
    ("GET", "/v1/config/providers/{}/keys"),
    ("POST", "/v1/config/providers/{}/keys"),
    ("GET", PROVIDER_KEY_ROUTE),
    ("PATCH", PROVIDER_KEY_ROUTE),
    ("DELETE", PROVIDER_KEY_ROUTE),
    ("GET", "/v1/config/models"),
    ("POST", "/v1/config/models"),
    ("GET", "/v1/config/models/{}"),
    ("PATCH", "/v1/config/models/{}"),
    ("DELETE", "/v1/config/models/{}"),
    ("POST", "/v1/config/providers/{}/test"),
    ("POST", PROVIDER_KEY_TEST_ROUTE),
    ("POST", "/v1/config/models/{}/test"),
    ("GET", "/v1/config/provider-types"),
    // 模型配置页 v3（数据结构 v0.2，MH 12-09 定稿）：预设、拉模型列表、本机服务检测、一次加多个模型。
    ("GET", "/v1/config/provider-presets"),
    ("POST", "/v1/config/model-discovery"),
    ("GET", "/v1/config/local-services"),
    ("POST", "/v1/config/providers/{}/models:bulk"),
    ("GET", "/v1/config/pricing-schema"),
    ("GET", "/v1/config/price-catalog"),
    ("GET", "/v1/usage/records"),
    ("GET", "/v1/usage/summary"),
    ("GET", "/v1/usage/export"),
    ("DELETE", "/v1/usage/records"),
];

/// 白名单校验：方法与路径都命中才放行。
pub(super) fn check(method: &str, path: &str) -> Result<(), &'static str> {
    const DENIED: &str = ERR_ROUTE_NOT_ALLOWED;
    let (_, pattern) = ALLOWED
        .iter()
        .find(|(allowed, pattern)| *allowed == method && matches(pattern, path))
        .ok_or(DENIED)?;
    if let Some((_, index)) = KEY_REF_ROUTES.iter().find(|(route, _)| route == pattern) {
        let segment = path.split('/').nth(*index).unwrap_or_default();
        let decoded = urlencoding::decode(segment).map_err(|_| DENIED)?;
        parse_key_ref(&decoded).ok_or(DENIED)?;
    }
    Ok(())
}

fn matches(pattern: &str, path: &str) -> bool {
    let expected: Vec<&str> = pattern.split('/').collect();
    let actual: Vec<&str> = path.split('/').collect();
    expected.len() == actual.len()
        && expected.iter().zip(&actual).all(|(want, got)| {
            if *want == PARAM {
                is_segment(got)
            } else {
                want == got
            }
        })
}

/// 一个编码后的路径段：只许 URL 非保留字符和 `%`，解码后不能是 `.` / `..`、不能含控制字符或反斜杠。
fn is_segment(segment: &str) -> bool {
    if segment.is_empty()
        || segment.len() > 256
        || !segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~%".contains(&b))
    {
        return false;
    }
    match urlencoding::decode(segment) {
        Ok(decoded) => {
            decoded != "."
                && decoded != ".."
                && !decoded.chars().any(|c| c.is_control() || c == '\\')
        }
        Err(_) => false,
    }
}

/// 宿主界面语言（与通知、终端桥同源）。组件按它给表单 schema、供应商类型和测试结果配文字，
/// 不带时一律是英文。
pub(super) fn ui_locale() -> &'static str {
    stabledge_tui_client::i18n::resolve_locale(
        &crate::plugin::window::web::title_i18n::current_tag(crate::host::try_app_state()),
    )
}

/// 管道参数：和 MH `config_request(method, path, *, body, query, locale)` 一一对应。
fn params(request: &MeCoreConfigRequest, locale: &str) -> Value {
    json!({
        "method": request.method,
        "path": request.path,
        "query": request.query,
        "body": request.body,
        "locale": locale,
    })
}

/// 组件回的 `{status, body}`：业务上的 4xx/5xx 也在这里（§1.3：`err` 只表示传输层失败）。
fn parse_reply(reply: Value) -> Result<MeCoreConfigResponse, ChannelError> {
    let bad = || ChannelError::new(ERR_BAD_REPLY, "model core returned an unexpected reply");
    let Value::Object(mut reply) = reply else {
        return Err(bad());
    };
    let status = reply
        .get("status")
        .and_then(Value::as_u64)
        .and_then(|status| u16::try_from(status).ok())
        .filter(|status| (100..=599).contains(status))
        .ok_or_else(bad)?;
    let body = reply.remove("body").unwrap_or(Value::Null);
    Ok(MeCoreConfigResponse { status, body })
}

/// 代调一次：校验白名单 → 经管道交给组件 → 原样带回状态码与正文。
pub(super) async fn forward(
    request: &MeCoreConfigRequest,
    locale: &str,
) -> Result<MeCoreConfigResponse, ChannelError> {
    check(&request.method, &request.path)
        .map_err(|code| ChannelError::new(code, "route is not allowed"))?;
    let reply = channel::call(
        METHOD_CONFIG_REQUEST,
        params(request, locale),
        None,
        CONFIG_TIMEOUT,
    )
    .await?;
    parse_reply(reply)
}

#[cfg(test)]
#[path = "config_proxy_tests.rs"]
mod tests;
