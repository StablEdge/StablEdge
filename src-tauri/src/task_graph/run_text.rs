//! 运行记录里带键文案的翻译（前端 `observability/runText.ts::translateRunText` 的 Rust 版）。
//!
//! 宿主任务引擎的 `summary` 存 `{"textKey","params"?,"code"?}`（`task_engine::text`），终端显示和回给
//! 模型前按宿主界面语言翻译；不是这个形状（旧记录的成句文本）原样返回。

use serde_json::{Map, Value};

use super::constants::text_keys::NAMESPACE_PREFIX;
use super::messages;
use super::schema;

const KEY_TEXT_KEY: &str = "textKey";
const KEY_PARAMS: &str = "params";
const KEY_CODE: &str = "code";
const NODE_TYPE_PARAM: &str = "nodeType";
const LABEL_PARAM: &str = "label";
const KEY_PARAM_SUFFIX: &str = "Key";
const JSON_OBJECT_OPEN: char = '{';

/// 是带键文案的形状就返回它。
fn as_run_text(value: &Value) -> Option<&Map<String, Value>> {
    let object = value.as_object()?;
    let key = object.get(KEY_TEXT_KEY)?.as_str()?;
    if key.is_empty() {
        return None;
    }
    let params_ok = object.get(KEY_PARAMS).is_none_or(Value::is_object);
    let code_ok = object.get(KEY_CODE).is_none_or(Value::is_string);
    (params_ok && code_ok).then_some(object)
}

fn tasks_text(key: &str, params: &[(&str, &str)]) -> String {
    messages::render(&format!("{NAMESPACE_PREFIX}{key}"), params)
}

/// 参数值的显示串（i18next 插值同 `String(value)`）。
fn plain(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn translate_params(params: &Map<String, Value>) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(params.len() + 1);
    for (name, value) in params {
        let stripped = name
            .strip_suffix(KEY_PARAM_SUFFIX)
            .filter(|rest| !rest.is_empty());
        match (name.as_str(), value) {
            (NODE_TYPE_PARAM, Value::String(node_type)) => {
                out.push((name.clone(), node_type.clone()));
                out.push((LABEL_PARAM.to_owned(), schema::node_label(node_type)));
            }
            (_, Value::String(key)) if stripped.is_some() => {
                let base = stripped.unwrap_or_default().to_owned();
                out.push((base, tasks_text(key, &[])));
            }
            _ => match as_run_text(value) {
                Some(nested) => out.push((name.clone(), translate_object(nested))),
                None => out.push((name.clone(), plain(value))),
            },
        }
    }
    out
}

fn translate_object(object: &Map<String, Value>) -> String {
    let key = object
        .get(KEY_TEXT_KEY)
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = object
        .get(KEY_PARAMS)
        .and_then(Value::as_object)
        .map(translate_params)
        .unwrap_or_default();
    let borrowed: Vec<(&str, &str)> = params
        .iter()
        .map(|(n, v)| (n.as_str(), v.as_str()))
        .collect();
    let text = tasks_text(key, &borrowed);
    match object.get(KEY_CODE).and_then(Value::as_str) {
        Some(code) if !code.is_empty() => format!("[{code}] {text}"),
        _ => text,
    }
}

/// 翻译一段运行记录文案；不是带键形状时原样返回。
pub(crate) fn translate(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with(JSON_OBJECT_OPEN) {
        return raw.to_owned();
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(value) => as_run_text(&value).map_or_else(|| raw.to_owned(), translate_object),
        Err(_) => raw.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_sentences_pass_through() {
        assert_eq!(translate("旧记录"), "旧记录");
        assert_eq!(translate("{not json"), "{not json");
        assert_eq!(translate(r#"{"other":1}"#), r#"{"other":1}"#);
    }

    #[test]
    fn keyed_text_is_rendered_with_code_prefix() {
        let raw = r#"{"textKey":"hostRun.reviewRejected","code":"TASK_ENGINE_NODE_FAILED"}"#;
        let text = translate(raw);
        assert!(text.starts_with("[TASK_ENGINE_NODE_FAILED] "), "{text}");
        assert!(!text.contains("textKey"), "{text}");
    }

    #[test]
    fn node_type_adds_label_and_key_params_are_translated() {
        let params =
            serde_json::json!({"nodeType": "delay", "sourceKey": "engine.limitSource.config"});
        let out = translate_params(params.as_object().expect("object"));
        let names: Vec<&str> = out.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["nodeType", "label", "source"]);
        assert_eq!(out[1].1, schema::node_label("delay"));
    }
}
