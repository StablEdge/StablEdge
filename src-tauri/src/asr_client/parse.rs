//! DAB 响应体 → 对外类型。只认契约里的字段，未知模式 / 原因 / 多余字段都宽松跳过。

use super::errors::{AsrError, AsrErrorKind};
use super::features::AsrFeatures;
use super::types::{
    AsrCapability, AsrConstraints, AsrMode, AsrModelInfo, AsrResult, AsrSentence, AsrTaskState,
    AsrTaskStatus, AsrUnavailableReason, AsrUsage,
};
use super::wire;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::Value;

fn protocol(what: &str, error: impl std::fmt::Display) -> AsrError {
    AsrError::new(AsrErrorKind::Protocol, format!("{what}解析失败：{error}"))
}

fn decode<T: DeserializeOwned>(what: &str, body: &[u8]) -> Result<T, AsrError> {
    serde_json::from_slice(body).map_err(|error| protocol(what, error))
}

fn known_modes(values: &[String]) -> Vec<AsrMode> {
    values
        .iter()
        .filter_map(|value| AsrMode::from_wire(value))
        .collect()
}

#[derive(Deserialize)]
struct RawCapability {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    modes: Vec<String>,
    #[serde(default)]
    max_upload_bytes: Option<u64>,
    #[serde(default)]
    default_model: Option<String>,
    #[serde(default)]
    models: Vec<RawModel>,
}

#[derive(Deserialize)]
struct RawModel {
    model: String,
    #[serde(default)]
    modes: Vec<String>,
    #[serde(default)]
    capabilities: Vec<String>,
    #[serde(default)]
    timeout_seconds: Option<f64>,
    #[serde(default)]
    constraints: Option<RawConstraints>,
    #[serde(default)]
    features: Option<RawFeatures>,
}

/// 只认明确为 `true` 的能力；缺失、null 或其他取值都按不支持。
#[derive(Deserialize, Default)]
struct RawFeatures {
    #[serde(default)]
    diarization: Option<Value>,
    #[serde(default)]
    segment_timestamps: Option<Value>,
}

fn declared(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Bool(true)))
}

#[derive(Deserialize, Default)]
struct RawConstraints {
    #[serde(default)]
    max_file_size_mb: Option<f64>,
    #[serde(default)]
    max_duration_seconds: Option<f64>,
    #[serde(default)]
    formats: Option<Vec<String>>,
}

pub(crate) fn capability(body: &[u8]) -> Result<AsrCapability, AsrError> {
    let raw: RawCapability = decode("能力声明", body)?;
    let reason = match (raw.enabled, raw.reason.as_deref()) {
        (true, _) => None,
        (false, Some(reason)) => Some(AsrUnavailableReason::from_wire(reason)),
        (false, None) => Some(AsrUnavailableReason::Other),
    };
    Ok(AsrCapability {
        enabled: raw.enabled,
        reason,
        modes: known_modes(&raw.modes),
        max_upload_bytes: raw.max_upload_bytes.unwrap_or_default(),
        default_model: raw.default_model,
        models: raw.models.into_iter().map(model).collect(),
    })
}

fn model(raw: RawModel) -> AsrModelInfo {
    let constraints = raw.constraints.unwrap_or_default();
    let features = raw.features.unwrap_or_default();
    AsrModelInfo {
        model: raw.model,
        modes: known_modes(&raw.modes),
        capabilities: raw.capabilities,
        timeout_seconds: raw
            .timeout_seconds
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
            .map(|seconds| seconds.ceil() as u64),
        constraints: AsrConstraints {
            max_file_size_mb: constraints.max_file_size_mb,
            max_duration_seconds: constraints.max_duration_seconds,
            formats: constraints.formats,
        },
        features: AsrFeatures {
            diarization: declared(features.diarization.as_ref()),
            segment_timestamps: declared(features.segment_timestamps.as_ref()),
        },
    }
}

#[derive(Deserialize)]
struct RawAccepted {
    task_id: String,
}

/// 提交成功（202）后的 task_id，原样保存、原样带回。
pub(crate) fn accepted_task_id(body: &[u8]) -> Result<String, AsrError> {
    let raw: RawAccepted = decode("提交回执", body)?;
    if raw.task_id.trim().is_empty() {
        return Err(protocol("提交回执", "task_id 为空"));
    }
    Ok(raw.task_id)
}

#[derive(Deserialize)]
struct RawTask {
    status: String,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<Value>,
    #[serde(default)]
    usage: Option<RawUsage>,
    #[serde(default)]
    model: Option<String>,
}

#[derive(Deserialize)]
struct RawUsage {
    #[serde(default)]
    audio_seconds: Option<f64>,
    #[serde(default)]
    reused: bool,
}

#[derive(Deserialize)]
struct RawSentence {
    #[serde(default)]
    index: u32,
    #[serde(default)]
    speaker: Option<Value>,
    #[serde(default)]
    text: String,
    /// 整数毫秒（旧任务为 null）。按数字宽松读（偶尔带 `.0` 也接受），负数、非数字按没给；
    /// 同一句里的显示字符串 `start` / `end` 和浮点秒 `start_s` / `end_s` 不读。
    #[serde(default)]
    start_ms: Option<Value>,
    #[serde(default)]
    end_ms: Option<Value>,
}

fn millis(value: Option<&Value>) -> Option<u64> {
    let number = value?.as_f64()?;
    (number.is_finite() && number >= 0.0).then(|| number.round() as u64)
}

pub(crate) fn task(body: &[u8]) -> Result<AsrTaskStatus, AsrError> {
    let raw: RawTask = decode("任务状态", body)?;
    let state = match raw.status.as_str() {
        wire::STATUS_WAITING => AsrTaskState::Waiting,
        wire::STATUS_PROCESSING => AsrTaskState::Processing,
        wire::STATUS_COMPLETED => AsrTaskState::Completed(result(raw.result.unwrap_or_default())?),
        wire::STATUS_FAILED => AsrTaskState::Failed(text_of(raw.error.unwrap_or_default())),
        wire::STATUS_CANCELLED => AsrTaskState::Cancelled,
        other => return Err(protocol("任务状态", format!("未知状态 {other}"))),
    };
    Ok(AsrTaskStatus {
        state,
        usage: raw.usage.map(|usage| AsrUsage {
            audio_seconds: usage.audio_seconds.unwrap_or_default(),
            reused: usage.reused,
        }),
        model: raw.model,
    })
}

/// 结果按形状识别：有 `sentences` 是逐句结果，有 `dialogue` 是带说话人的对话行，否则取 `text`。
/// 逐句结果是空列表时不算，继续看下一种形状。
fn result(value: Value) -> Result<AsrResult, AsrError> {
    let listed = value
        .get(wire::RESULT_SENTENCES)
        .filter(|items| items.as_array().is_some_and(|list| !list.is_empty()));
    if let Some(sentences) = listed {
        let raw: Vec<RawSentence> = serde_json::from_value(sentences.clone())
            .map_err(|error| protocol("识别结果", error))?;
        return Ok(AsrResult::Sentences(
            raw.into_iter()
                .map(|sentence| AsrSentence {
                    index: sentence.index,
                    speaker: sentence
                        .speaker
                        .map(text_of)
                        .filter(|speaker| !speaker.is_empty()),
                    text: sentence.text,
                    start_ms: millis(sentence.start_ms.as_ref()),
                    end_ms: millis(sentence.end_ms.as_ref()),
                })
                .collect(),
        ));
    }
    if let Some(dialogue) = value.get(wire::RESULT_DIALOGUE) {
        let lines: Vec<String> = serde_json::from_value(dialogue.clone())
            .map_err(|error| protocol("识别结果", error))?;
        return Ok(AsrResult::Dialogue(lines));
    }
    match value.get(wire::RESULT_TEXT) {
        Some(text) => Ok(AsrResult::Text(text_of(text.clone()))),
        // 只有空的逐句列表：识别完成但没有文字，交给调用方按「没有人声」处理。
        None if value
            .get(wire::RESULT_SENTENCES)
            .is_some_and(Value::is_array) =>
        {
            Ok(AsrResult::Sentences(Vec::new()))
        }
        None => Err(protocol("识别结果", "缺少 text / dialogue / sentences")),
    }
}

/// 字符串原样取出；对象优先取 `message`；其它 JSON 值转成文本（说话人编号可能是数字）。
fn text_of(value: Value) -> String {
    match value {
        Value::String(text) => text,
        Value::Null => String::new(),
        Value::Object(map) => match map.get("message") {
            Some(Value::String(message)) => message.clone(),
            _ => Value::Object(map).to_string(),
        },
        other => other.to_string(),
    }
}

#[cfg(test)]
#[path = "parse_tests.rs"]
mod tests;
