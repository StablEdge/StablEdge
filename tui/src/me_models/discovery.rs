//! 拉模型列表与保存的公共部分（选模型页 [`super::select`] 用）：草稿服务商、拉列表请求与失败说法、
//! 拉到的模型 → 写入条目、一次加多个模型、保存草稿（同图形版 `mePresetSetup.ts`、`meDiscoveryText.ts`）。

use serde_json::{json, Map, Value};

use super::core::{self, text, Failure, Host};
use super::wire::{codes, fields as f, http, kinds, routes, FIRST_KEY_SLOT};
use crate::i18n::{t, tf};

/// 没保存的服务商：预设、接入方式、地址；Key 已写进凭据库时 `key_written`（引用 `keychain:<id>/1`）。
pub struct Draft {
    pub provider_id: String,
    pub preset: Value,
    pub connection: Value,
    pub base_url: String,
    pub key_written: bool,
}

impl Draft {
    pub fn key_ref(&self) -> Option<String> {
        self.key_written
            .then(|| core::key_ref(&self.provider_id, FIRST_KEY_SLOT))
    }

    /// 作罢：删掉草稿 Key。
    pub fn drop_key(&self, host: &mut dyn Host) {
        if self.key_written {
            core::key_delete(host, &self.provider_id, FIRST_KEY_SLOT);
        }
    }

    /// 地址和接入方式默认的一样时不传，交给核心按接入方式取。
    fn custom_url(&self) -> Option<&str> {
        let url = self.base_url.trim();
        (!url.is_empty() && url != text(&self.connection, f::BASE_URL)).then_some(url)
    }
}

/// 没保存的服务商拉模型列表。
pub fn discover_draft(host: &mut dyn Host, draft: &Draft) -> Result<Value, Failure> {
    let mut body = Map::new();
    body.insert(f::PRESET_ID.into(), text(&draft.preset, f::ID).into());
    body.insert(
        f::CONNECTION_ID.into(),
        text(&draft.connection, f::ID).into(),
    );
    if let Some(url) = draft.custom_url() {
        body.insert(f::BASE_URL.into(), url.into());
    }
    if let Some(key_ref) = draft.key_ref() {
        body.insert(f::KEY_REF.into(), key_ref.into());
    }
    core::post(host, routes::DISCOVERY, Value::Object(body))
}

/// 拉列表失败是因为 Key 要发往还没确认的地址：取核心给的地址（终端不推断）。
pub fn untrusted_origin(result: &Result<Value, Failure>) -> Option<String> {
    let error = &result.as_ref().ok()?[f::ERROR];
    (text(error, f::CODE) == codes::ORIGIN_NOT_TRUSTED)
        .then(|| text(&error[f::DETAIL], f::ORIGIN).to_owned())
        .filter(|origin| !origin.is_empty())
}

/// 拉列表失败那一行（同 `discoveryErrorText`）。
pub fn discovery_error(error: &Value) -> String {
    let detail = &error[f::DETAIL];
    let host = text(detail, f::HOST);
    let with_host = |key: &str, fallback: &str| match host {
        "" => t(fallback),
        host => tf(key, &[("host", host)]),
    };
    match text(error, f::CODE) {
        codes::CONNECTION_FAILED => match detail[f::PORT].as_u64() {
            Some(port) if detail[f::LOCAL].as_bool() == Some(true) => tf(
                "settings:meCore.cfg.err.connectLocal",
                &[("port", &port.to_string())],
            ),
            _ => with_host(
                "settings:meCore.cfg.err.connect",
                "settings:meCore.cfg.err.connectUnknown",
            ),
        },
        codes::CONNECT_TIMEOUT | codes::READ_TIMEOUT => with_host(
            "settings:meCore.cfg.err.timeout",
            "settings:meCore.cfg.err.timeoutUnknown",
        ),
        codes::AUTH_FAILED => t("settings:meCore.cfg.err.auth"),
        codes::NO_ENABLED_KEY => t("settings:meCore.cfg.err.noKey"),
        codes::NOT_SUPPORTED => t("settings:meCore.cfg.err.notSupported"),
        codes::BAD_RESPONSE => t("settings:meCore.cfg.err.badResponse"),
        code => {
            let message = Some(text(error, f::MESSAGE))
                .filter(|m| !m.is_empty())
                .unwrap_or(code);
            tf("settings:meCore.cfg.err.other", &[("message", message)])
        }
    }
}

/// `40K` / `1M`（同模型浮层）。
pub fn context_label(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        format!("{}M", tokens / 1_000_000)
    } else {
        format!("{}K", tokens / 1000)
    }
}

pub fn is_chat(model: &Value) -> bool {
    matches!(text(model, f::KIND), kinds::CHAT | kinds::UNKNOWN | "")
}

/// 拉到的模型右侧那串：「40K · 工具 · 思考」；非对话模型只写用途，已添加的只写「已添加」。
pub fn tags(model: &Value) -> String {
    if !text(model, f::CONFIGURED_AS).is_empty() {
        return t("settings:meCore.cfg.model.added");
    }
    if !is_chat(model) {
        return crate::sync_panels::label_or_raw("settings:meCore.cfg.kind.", text(model, f::KIND));
    }
    let caps = &model[f::CAPABILITIES];
    let mut parts = Vec::new();
    if let Some(n) = model[f::CONTEXT_WINDOW].as_u64().filter(|n| *n > 0) {
        parts.push(context_label(n));
    }
    for (cap, key) in [
        ("tools", "settings:meCore.cfg.cap.tools"),
        ("vision", "settings:meCore.cfg.cap.vision"),
        ("thinking", "settings:meCore.cfg.cap.thinking"),
    ] {
        if caps[cap].as_bool() == Some(true) {
            parts.push(t(key));
        }
    }
    parts.join(" · ")
}

/// 新核心（P-005 起）的拉列表结果一定带这个键（值可以是 null）。
const RICH_FIELD: &str = "default_thinking";

/// 拉到的模型 → 一次写入的条目：上游名加上已知的能力字段（同 `bulkInputOf` / `capabilityConfigOf`）。
pub fn bulk_input(model: &Value) -> Value {
    let mut out = Map::new();
    out.insert(f::PROVIDER_MODEL_NAME.into(), text(model, f::ID).into());
    let caps = &model[f::CAPABILITIES];
    let count = |v: &Value| v.as_u64().filter(|n| *n > 0).map(Value::from);
    let flag = |v: &Value| v.as_bool().map(Value::from);
    let list = |v: &Value| v.is_array().then(|| v.clone());
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            out.insert(key.into(), value);
        }
    };
    put(f::CONTEXT_WINDOW, count(&model[f::CONTEXT_WINDOW]));
    put("is_multimodal", flag(&caps["vision"]));
    put("has_thinking", flag(&caps["thinking"]));
    // 老核心的写入接口拒收多出来的字段：结果里没有新字段时只写上面三项。
    if model.get(RICH_FIELD).is_some() {
        put(f::MAX_OUTPUT_TOKENS, count(&model[f::MAX_OUTPUT_TOKENS]));
        put("input_modalities", list(&model["input_modalities"]));
        put("supports_tools", flag(&caps["tools"]));
        for key in ["supports_thinking_disabled", "thinking_forced", RICH_FIELD] {
            put(key, flag(&model[key]));
        }
        put("thinking_efforts", list(&model["thinking_efforts"]));
    }
    Value::Object(out)
}

/// 一次加多个模型；老核心没有 `models:bulk`（404）就逐个建（中途失败前面的保留）。
pub fn bulk_create(host: &mut dyn Host, provider: &str, models: Vec<Value>) -> Result<(), Failure> {
    if models.is_empty() {
        return Ok(());
    }
    let path = core::provider_path(provider);
    let revision = core::get(host, &path)?[f::REVISION].clone();
    let body = json!({ f::EXPECTED_REVISION: revision, f::MODELS: models });
    match core::post(host, &format!("{path}/{}", routes::BULK), body) {
        Err(failure) if failure.status == http::NOT_FOUND => {}
        other => return other.map(|_| ()),
    }
    for model in models {
        let upstream = text(&model, f::PROVIDER_MODEL_NAME);
        let body = json!({
            f::MODEL_ID: core::suggest_model_id(upstream),
            f::PROVIDER_ID: provider,
            f::CONFIG: { f::PROVIDER_MODEL_NAME: upstream },
        });
        core::post(host, routes::MODELS, body)?;
    }
    Ok(())
}

/// 保存草稿：建服务商（不传 name，显示名按语言从预设取）→ 加模型 → 测连接。回给用户看的一句话。
pub fn save_draft(
    host: &mut dyn Host,
    draft: &Draft,
    models: Vec<Value>,
) -> Result<String, (bool, Failure)> {
    let mut body = Map::new();
    body.insert(f::ID.into(), draft.provider_id.clone().into());
    body.insert(f::TYPE.into(), text(&draft.connection, f::TYPE).into());
    body.insert(f::PRESET.into(), text(&draft.preset, f::ID).into());
    body.insert(f::CONNECTION.into(), text(&draft.connection, f::ID).into());
    let config = draft
        .custom_url()
        .map_or_else(|| json!({}), |url| json!({ f::BASE_URL: url }));
    body.insert(f::CONFIG.into(), config);
    if let Some(key_ref) = draft.key_ref() {
        body.insert(f::INITIAL_KEY.into(), json!({ f::KEY_REF: key_ref }));
    }
    core::post(host, routes::PROVIDERS, Value::Object(body)).map_err(|e| (false, e))?;
    // 服务商已经建好：后面失败算「没做完」，不再删草稿 Key。
    if models.is_empty() {
        return Ok(t("settings:meCore.form.saved"));
    }
    bulk_create(host, &draft.provider_id, models).map_err(|e| (true, e))?;
    let test_path = format!(
        "{}/{}",
        core::provider_path(&draft.provider_id),
        routes::TEST
    );
    Ok(core::test_text(core::post(host, &test_path, json!({}))))
}
