//! 模型目录整形与思考强度判定（纯函数，不碰宿主状态）。
//!
//! 目录项原样来自 DAB（经 sidecar `/model-keys` 的 `data.models` 透传）。这里只按字段名取值，
//! 不认厂商、不按 key 前缀分组；`group` 目录里有就原样带，没有就不带。
//!
//! 思考强度的取法与图形版 `threadEffort.ts` 一致：对话记住的档位在当前模型的档位表里就用它，
//! 否则用模型默认档（目录项的 `thinking_effort.id`，没有就取表里 `is_default` 的那一档）。

use serde_json::{json, Map, Value};

use super::protocol::{codes, BridgeError};
use super::text::{keys, localized};

/// DAB 目录项字段名。
mod raw {
    pub const MODEL_KEY: &str = "model_key";
    pub const DISPLAY_NAME: &str = "display_name";
    pub const DESCRIPTION: &str = "description";
    pub const ACCESS_SCOPE: &str = "access_scope";
    pub const THINKING_EFFORT: &str = "thinking_effort";
    pub const THINKING_EFFORTS: &str = "thinking_efforts";
    pub const ID: &str = "id";
    pub const IS_DEFAULT: &str = "is_default";
    pub const CAPABILITIES: &str = "capabilities";
    pub const IS_MULTIMODAL: &str = "is_multimodal";
    pub const CONTEXT_WINDOW_TOKENS: &str = "context_window_tokens";
    pub const PRICING: &str = "pricing";
    pub const GROUP: &str = "group";
}

/// 「自动选模型」占位 key：不是真模型，不列出。
const AUTO_MODEL_KEY: &str = "auto";
/// 思考强度档位 id 的长度上限（正常是 low/medium/high 这类短词）。
pub(super) const MAX_EFFORT_LEN: usize = 64;

fn text<'a>(item: &'a Value, key: &str) -> Option<&'a str> {
    item.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn key_of(item: &Value) -> Option<&str> {
    text(item, raw::MODEL_KEY).filter(|key| !key.eq_ignore_ascii_case(AUTO_MODEL_KEY))
}

/// 档位表：`[{id, display_name, is_default}]`；也容忍直接给字符串的旧形状。
fn raw_efforts(item: &Value) -> Option<Vec<(String, String, bool)>> {
    let list = item.get(raw::THINKING_EFFORTS)?.as_array()?;
    Some(
        list.iter()
            .filter_map(|entry| match entry {
                Value::String(id) if !id.trim().is_empty() => {
                    Some((id.trim().to_owned(), id.trim().to_owned(), false))
                }
                Value::Object(_) => {
                    let id = text(entry, raw::ID)?.to_owned();
                    let label = text(entry, raw::DISPLAY_NAME).unwrap_or(&id).to_owned();
                    let is_default = entry.get(raw::IS_DEFAULT).and_then(Value::as_bool);
                    Some((id, label, is_default == Some(true)))
                }
                _ => None,
            })
            .collect(),
    )
}

fn raw_default(item: &Value) -> Option<String> {
    let explicit = item
        .get(raw::THINKING_EFFORT)
        .and_then(|effort| text(effort, raw::ID))
        .map(str::to_owned);
    explicit.or_else(|| {
        raw_efforts(item)?
            .into_iter()
            .find(|(_, _, is_default)| *is_default)
            .map(|(id, _, _)| id)
    })
}

/// 一条目录项 → 终端要的形状；`auto` 和没有 key 的项跳过。
pub(super) fn shape_item(item: &Value) -> Option<Value> {
    let key = key_of(item)?;
    let caps = item.get(raw::CAPABILITIES).cloned().unwrap_or(Value::Null);
    let default = raw_default(item);
    let efforts: Vec<Value> = raw_efforts(item)
        .unwrap_or_default()
        .into_iter()
        .map(|(id, label, _)| {
            let is_default = default.as_deref() == Some(id.as_str());
            json!({ "id": id, "display_name": label, "is_default": is_default })
        })
        .collect();
    let mut capabilities = Map::new();
    capabilities.insert(
        raw::IS_MULTIMODAL.to_owned(),
        Value::from(caps.get(raw::IS_MULTIMODAL).and_then(Value::as_bool) == Some(true)),
    );
    capabilities.insert(
        raw::CONTEXT_WINDOW_TOKENS.to_owned(),
        caps.get(raw::CONTEXT_WINDOW_TOKENS)
            .filter(|tokens| tokens.is_number())
            .cloned()
            .unwrap_or(Value::Null),
    );
    if let Some(pricing) = caps.get(raw::PRICING).filter(|p| !p.is_null()) {
        capabilities.insert(raw::PRICING.to_owned(), pricing.clone());
    }
    // 访问范围在顶层或 capabilities 里都可能出现。
    let access_scope = text(item, raw::ACCESS_SCOPE).or_else(|| text(&caps, raw::ACCESS_SCOPE));
    let mut shaped = json!({
        "key": key,
        "display_name": text(item, raw::DISPLAY_NAME).unwrap_or(key),
        "description": text(item, raw::DESCRIPTION).unwrap_or_default(),
        "access_scope": access_scope,
        "thinking_efforts": efforts,
        "capabilities": Value::Object(capabilities),
    });
    if let Some(group) = item.get(raw::GROUP).filter(|g| !g.is_null()) {
        shaped[raw::GROUP] = group.clone();
    }
    Some(shaped)
}

/// `models.list` 的 `items`：按目录顺序、只留可用清单里的；清单里有但目录没有的
/// （旧 sidecar 不给目录时就是全部）补一条只有名字的。
pub(super) fn catalog_items(keys: &[String], models: &[Value]) -> Vec<Value> {
    let mut covered: Vec<&str> = Vec::new();
    let mut items: Vec<Value> = Vec::new();
    for item in models {
        let Some(key) = key_of(item) else { continue };
        if !keys.iter().any(|k| k == key) || covered.contains(&key) {
            continue;
        }
        if let Some(shaped) = shape_item(item) {
            covered.push(key);
            items.push(shaped);
        }
    }
    for key in keys {
        if !covered.contains(&key.as_str()) {
            let mut bare = Map::new();
            bare.insert(raw::MODEL_KEY.to_owned(), Value::from(key.as_str()));
            items.extend(shape_item(&Value::Object(bare)));
            covered.push(key.as_str());
        }
    }
    items
}

fn find<'a>(models: &'a [Value], key: &str) -> Option<&'a Value> {
    models.iter().find(|item| key_of(item) == Some(key))
}

/// 这个模型的档位 id 列表；目录里没有这个模型或没给档位表时是 `None`（不知道，不拦）。
pub(super) fn offered_efforts(models: &[Value], key: &str) -> Option<Vec<String>> {
    let efforts = raw_efforts(find(models, key)?)?;
    Some(efforts.into_iter().map(|(id, _, _)| id).collect())
}

/// 这个模型的默认档位。
pub(super) fn default_effort(models: &[Value], key: &str) -> Option<String> {
    raw_default(find(models, key)?)
}

/// 校验客户端给的档位：空、过长、不在档位表里都不收；档位表未知时只做格式检查。
pub(super) fn check_effort(offered: Option<&[String]>, raw: &str) -> Result<String, BridgeError> {
    let effort = raw.trim();
    if effort.is_empty() || effort.len() > MAX_EFFORT_LEN {
        return Err(localized(codes::BAD_REQUEST, keys::EFFORT_INVALID, &[]));
    }
    match offered {
        Some([]) => Err(localized(
            codes::BAD_REQUEST,
            keys::EFFORT_NOT_SUPPORTED,
            &[("effort", effort)],
        )),
        Some(list) if !list.iter().any(|id| id == effort) => {
            let allowed = list.join(" / ");
            Err(localized(
                codes::BAD_REQUEST,
                keys::EFFORT_UNAVAILABLE,
                &[("effort", effort), ("allowed", &allowed)],
            ))
        }
        _ => Ok(effort.to_owned()),
    }
}

/// 这一轮实际用的档位：记住的在档位表里就用它，否则用默认档；档位表未知时信记住的。
pub(super) fn resolve_turn_effort(
    offered: Option<&[String]>,
    default: Option<&str>,
    remembered: Option<&str>,
) -> Option<String> {
    let picked = match offered {
        None => remembered.or(default),
        Some(list) => remembered
            .filter(|effort| list.iter().any(|id| id == effort))
            .or(default.filter(|_| !list.is_empty())),
    };
    picked.map(str::to_owned)
}

/// 模型在不在可用清单里（清单拿不到时不拦，由发流时的校验兜底）。
pub(super) fn check_model_in(available: &[String], key: &str) -> Result<String, BridgeError> {
    if !available.is_empty() && !available.iter().any(|item| item == key) {
        return Err(localized(
            codes::NO_MODEL,
            keys::MODEL_UNAVAILABLE,
            &[("model", key)],
        ));
    }
    Ok(key.to_owned())
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
