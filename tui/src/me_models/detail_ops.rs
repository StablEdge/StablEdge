//! 服务商详情页上的写入与行文案（[`super::detail`] 用）：改名、改地址（改完重测）、启停、测试、
//! Key 池（加：先写凭据库再加引用；删：先删引用再删凭据库，同 `meKeyPoolOps.ts`）、来源信任。

use serde_json::{json, Value};

use super::core::{self, text, Host};
use super::providers::{status_label, tone_of};
use super::wire::{fields as f, routes, status as st};
use super::{Nav, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::Row;
use crate::theme::Tone;

/// 写完重读这一页，提示一句。
fn done(result: Result<Value, core::Failure>, ok: String) -> Step {
    match result {
        Ok(_) => Step::then(Nav::Reload, ok),
        Err(failure) => Step::then(Nav::Reload, failure.text()),
    }
}

fn enabled(item: &Value) -> bool {
    item[f::ENABLED].as_bool() != Some(false)
}

/// 启停一个对象（服务商、Key、模型都有 `enabled`）。
pub fn toggle(host: &mut dyn Host, path: &str, current: &Value) -> Step {
    let on = enabled(current);
    let ok = t(if on {
        "settings:meCore.provider.disable"
    } else {
        "settings:meCore.provider.enable"
    });
    done(core::patch(host, path, json!({ f::ENABLED: !on })), ok)
}

pub fn rename(host: &mut dyn Host, id: &str, name: &str) -> Step {
    let result = core::patch(host, &core::provider_path(id), json!({ f::NAME: name }));
    done(result, t("settings:meCore.form.saved"))
}

/// 改服务地址，改完重测一次连接（同 `MeProviderUrlField`）；留空是回到接入方式默认的地址。
pub fn set_url(host: &mut dyn Host, id: &str, provider: &Value, url: &str) -> Step {
    if url == text(&provider[f::CONFIG], f::BASE_URL) {
        return Step::default();
    }
    let patch = json!({ f::CONFIG: { f::BASE_URL: url } });
    if let Err(failure) = core::patch(host, &core::provider_path(id), patch) {
        return Step::then(Nav::Reload, failure.text());
    }
    Step::then(Nav::Reload, test_provider(host, id))
}

pub fn test_provider(host: &mut dyn Host, id: &str) -> String {
    let path = format!("{}/{}", core::provider_path(id), routes::TEST);
    core::test_text(core::post(host, &path, json!({})))
}

pub fn test_key(host: &mut dyn Host, provider: &str, key: &Value) -> String {
    let path = format!(
        "{}/{}",
        core::key_path(provider, text(key, f::KEY_REF)),
        routes::TEST
    );
    core::test_text(core::post(host, &path, json!({})))
}

pub fn test_model(host: &mut dyn Host, model: &Value) -> String {
    let path = format!(
        "{}/{}",
        core::model_path(text(model, f::MODEL_ID)),
        routes::TEST
    );
    core::test_text(core::post(host, &path, json!({})))
}

/// 加一把 Key：先写凭据库，再把引用加进配置，再单测这把。
pub fn add_key(host: &mut dyn Host, provider: &str, keys: &[Value], secret: &str) -> Step {
    let slot = core::next_slot(provider, keys);
    if let Err(failure) = core::key_set(host, provider, &slot, secret) {
        return Step::flash(failure.text());
    }
    let key_ref = core::key_ref(provider, &slot);
    if let Err(failure) = core::post(
        host,
        &core::keys_path(provider),
        json!({ f::KEY_REF: key_ref }),
    ) {
        core::key_delete(host, provider, &slot);
        return Step::then(Nav::Reload, failure.text());
    }
    let key = json!({ f::KEY_REF: key_ref });
    Step::then(Nav::Reload, test_key(host, provider, &key))
}

/// 删一把：先删配置里的引用，再删本应用写进凭据库的明文。
pub fn delete_key(host: &mut dyn Host, provider: &str, key: &Value) -> Step {
    let key_ref = text(key, f::KEY_REF);
    if let Err(failure) = core::delete(host, &core::key_path(provider, key_ref)) {
        return Step::then(Nav::Reload, failure.text());
    }
    if let Some((owner, slot)) = core::parse_key_ref(key_ref).filter(|(o, _)| *o == provider) {
        core::key_delete(host, owner, slot);
    }
    Step::then(Nav::Reload, t("settings:meCore.form.saved"))
}

/// 地址未确认的那几把 Key 和地址（地址取自核心）。
fn blocked(provider: &Value) -> Vec<(String, String)> {
    provider[f::LAST_ERROR][f::BLOCKED]
        .as_array()
        .map(|all| {
            all.iter()
                .map(|b| {
                    (
                        text(b, f::KEY_REF).to_owned(),
                        text(b, f::ORIGIN).to_owned(),
                    )
                })
                .filter(|(key_ref, origin)| !key_ref.is_empty() && !origin.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn origins(provider: &Value) -> Vec<String> {
    let mut out: Vec<String> = blocked(provider).into_iter().map(|(_, o)| o).collect();
    out.dedup();
    out
}

/// 确认信任时那一句：「Key 会发往 …」。
pub fn trust_text(provider: &Value) -> String {
    let origins = origins(provider).join(", ");
    tf("settings:meCore.cfg.trust.line", &[("origin", &origins)])
}

/// 地址未确认时顶上那一行；没有可用地址时说明要先检查服务地址。
pub fn banner(provider: &Value) -> Option<(String, Tone)> {
    if text(provider, f::STATUS) != st::PENDING_TRUST {
        return None;
    }
    let origins = origins(provider);
    Some(if origins.is_empty() {
        (t("settings:meCore.provider.trustNoOrigin"), Tone::Warning)
    } else {
        let line = format!(
            "{} {}",
            t("settings:meCore.provider.trustTitle"),
            origins.join(", ")
        );
        (line, Tone::Warning)
    })
}

pub fn trust_blocked(host: &mut dyn Host, provider: &Value) -> Step {
    for (key_ref, origin) in blocked(provider) {
        if let Err(failure) = core::trust(host, &key_ref, &origin) {
            return Step::then(Nav::Reload, failure.text());
        }
    }
    let id = text(provider, f::ID);
    Step::then(Nav::Reload, test_provider(host, id))
}

/// Key 一行：本应用写的写「Key 序号」，用户手写的引用原样显示。
pub fn key_row(index: usize, key: &Value) -> Row {
    let key_ref = text(key, f::KEY_REF);
    let label = match core::parse_key_ref(key_ref) {
        Some((_, slot)) => tf("settings:meCore.keys.label", &[("n", slot)]),
        None if key_ref.is_empty() => tf(
            "settings:meCore.keys.label",
            &[("n", &(index + 1).to_string())],
        ),
        None => key_ref.to_owned(),
    };
    state_row(label, key)
}

/// 模型一行：显示名（没有用标识），右侧状态和标签。
pub fn model_row(model: &Value) -> Row {
    let name = Some(text(model, f::DISPLAY_NAME)).filter(|n| !n.is_empty());
    let label = name.unwrap_or_else(|| text(model, f::MODEL_ID)).to_owned();
    let mut row = state_row(label, model);
    let tags = super::model::saved_tags(model);
    if !tags.is_empty() {
        row.right = format!("{} · {tags}", row.right);
    }
    row
}

fn state_row(label: String, item: &Value) -> Row {
    let state = match text(item, f::STATUS) {
        _ if !enabled(item) => st::DISABLED,
        "" => st::OK,
        state => state,
    };
    Row::item(label, status_label(state), tone_of(state))
}
