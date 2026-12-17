//! 转写客户端的对外类型。字段语义按 DAB 契约；未知取值一律宽松解析，不让新增字段打断旧客户端。

use super::constants::{BYTES_PER_MEGABYTE, UPLOAD_FILENAME_STEM};
use super::errors::{AsrError, AsrErrorKind};
use super::features::AsrFeatures;
use super::wire;
use std::path::PathBuf;

/// 识别模式：只出文本 / 带说话人 / 带说话人和时间轴。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AsrMode {
    Text,
    TextSpk,
    TextSpkTime,
}

impl AsrMode {
    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Text => wire::MODE_TEXT,
            Self::TextSpk => wire::MODE_TEXT_SPK,
            Self::TextSpkTime => wire::MODE_TEXT_SPK_TIME,
        }
    }

    pub fn from_wire(value: &str) -> Option<Self> {
        match value {
            wire::MODE_TEXT => Some(Self::Text),
            wire::MODE_TEXT_SPK => Some(Self::TextSpk),
            wire::MODE_TEXT_SPK_TIME => Some(Self::TextSpkTime),
            _ => None,
        }
    }
}

/// 要上传的音频：内存字节，或本机文件（流式上传，不整个读进内存）。
#[derive(Debug, Clone)]
pub enum AsrBody {
    Bytes(Vec<u8>),
    File(PathBuf),
}

#[derive(Debug, Clone)]
pub struct AsrSubmit {
    pub body: AsrBody,
    /// 只用来取扩展名（决定格式）；上传时统一改成 `audio.<ext>`，原名不出本机。
    pub filename: String,
    pub mode: AsrMode,
    pub model: Option<String>,
    pub language: Option<String>,
}

/// 上传用的扩展名与 Content-Type；扩展名不在支持列表时报 `FormatUnsupported`。
pub(crate) fn upload_format(filename: &str) -> Result<(String, &'static str), AsrError> {
    let extension = std::path::Path::new(filename)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    wire::UPLOAD_FORMATS
        .iter()
        .find(|(known, _)| *known == extension)
        .map(|(known, content_type)| (format!("{UPLOAD_FILENAME_STEM}.{known}"), *content_type))
        .ok_or_else(|| {
            AsrError::new(
                AsrErrorKind::FormatUnsupported,
                format!("不支持的音频格式：.{extension}"),
            )
        })
}

/// 能力声明为不可用时的原因。`Other` 兼容服务端以后新增的取值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrUnavailableReason {
    Disabled,
    EnterpriseIdentityRequired,
    NoModels,
    UpstreamUnavailable,
    Other,
}

impl AsrUnavailableReason {
    pub(crate) fn from_wire(value: &str) -> Self {
        match value {
            wire::REASON_DISABLED => Self::Disabled,
            wire::REASON_ENTERPRISE_IDENTITY_REQUIRED => Self::EnterpriseIdentityRequired,
            wire::REASON_NO_MODELS | wire::REASON_NO_VOICE_MODEL => Self::NoModels,
            wire::REASON_UPSTREAM_UNAVAILABLE => Self::UpstreamUnavailable,
            _ => Self::Other,
        }
    }
}

/// 模型的额外限制。缺失、null 或空对象都解析成全 `None`，表示只受 `max_upload_bytes` 限制。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AsrConstraints {
    pub max_file_size_mb: Option<f64>,
    pub max_duration_seconds: Option<f64>,
    pub formats: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrModelInfo {
    pub model: String,
    pub modes: Vec<AsrMode>,
    pub capabilities: Vec<String>,
    pub timeout_seconds: Option<u64>,
    pub constraints: AsrConstraints,
    /// 能力声明 `features`；没声明的一律按不支持。
    pub features: AsrFeatures,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrCapability {
    pub enabled: bool,
    pub reason: Option<AsrUnavailableReason>,
    pub modes: Vec<AsrMode>,
    pub max_upload_bytes: u64,
    pub default_model: Option<String>,
    pub models: Vec<AsrModelInfo>,
}

impl AsrCapability {
    /// 可用且声明支持该模式。
    pub fn supports(&self, mode: AsrMode) -> bool {
        self.enabled && self.modes.contains(&mode) && self.model_for(mode).is_some()
    }

    /// 选模型：默认模型支持该模式就用它，否则取第一个支持的。只按声明选，不认具体名字。
    pub fn model_for(&self, mode: AsrMode) -> Option<&AsrModelInfo> {
        let supports = |info: &&AsrModelInfo| info.modes.contains(&mode);
        self.default_model
            .as_deref()
            .and_then(|name| self.models.iter().find(|info| info.model == name))
            .filter(supports)
            .or_else(|| self.models.iter().find(supports))
    }

    /// 要用某模式时取模型；不可用或没有模型支持该模式时报对应错误（`Disabled` /
    /// `EnterpriseIdentityRequired` / `Unavailable`）。
    pub fn require(&self, mode: AsrMode) -> Result<&AsrModelInfo, AsrError> {
        if let Some(model) = self.model_for(mode).filter(|_| self.supports(mode)) {
            return Ok(model);
        }
        let kind = match self.reason {
            Some(AsrUnavailableReason::Disabled) => AsrErrorKind::Disabled,
            Some(AsrUnavailableReason::EnterpriseIdentityRequired) => {
                AsrErrorKind::EnterpriseIdentityRequired
            }
            _ => AsrErrorKind::Unavailable,
        };
        Err(AsrError::new(
            kind,
            format!("转写服务不支持 {} 模式", mode.as_wire()),
        ))
    }

    /// 上传前在本机核对体积、格式和时长，超限直接报错，不白传一次。
    /// `extension` 不带点；`duration_seconds` 不知道时传 `None`。
    pub fn check_upload(
        &self,
        model: Option<&AsrModelInfo>,
        extension: &str,
        bytes: u64,
        duration_seconds: Option<f64>,
    ) -> Result<(), AsrError> {
        let too_large =
            |what: &str| AsrError::new(AsrErrorKind::TooLarge, format!("音频{what}超过上限"));
        if self.max_upload_bytes > 0 && bytes > self.max_upload_bytes {
            return Err(too_large("大小"));
        }
        let Some(constraints) = model.map(|info| &info.constraints) else {
            return Ok(());
        };
        if let Some(max_mb) = constraints.max_file_size_mb {
            if bytes as f64 > max_mb * BYTES_PER_MEGABYTE {
                return Err(too_large("大小"));
            }
        }
        if let (Some(max), Some(actual)) = (constraints.max_duration_seconds, duration_seconds) {
            if actual > max {
                return Err(too_large("时长"));
            }
        }
        if let Some(formats) = constraints.formats.as_ref() {
            if !formats
                .iter()
                .any(|format| format.eq_ignore_ascii_case(extension))
            {
                return Err(AsrError::new(
                    AsrErrorKind::FormatUnsupported,
                    format!("当前模型不支持 .{extension}"),
                ));
            }
        }
        Ok(())
    }
}

/// 转写所处的阶段：上传中 / 排队中（可以取消）/ 识别中（服务端已开始，取消只是不再等结果）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrPhase {
    Uploading,
    Waiting,
    Processing,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrSentence {
    pub index: u32,
    pub speaker: Option<String>,
    pub text: String,
    /// 起止时间（整数毫秒，相对上传的这段音频开头）；上游没给时为 `None`。
    pub start_ms: Option<u64>,
    pub end_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AsrResult {
    Text(String),
    /// 每项形如 `SPK0：……`。
    Dialogue(Vec<String>),
    Sentences(Vec<AsrSentence>),
}

impl AsrResult {
    /// 拼成一段纯文本（听写回填用）。
    pub fn plain_text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Dialogue(lines) => lines.join("\n"),
            Self::Sentences(sentences) => sentences
                .iter()
                .map(|sentence| sentence.text.as_str())
                .collect::<Vec<_>>()
                .join("\n"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AsrUsage {
    pub audio_seconds: f64,
    /// 服务端复用了之前同一音频的结果。
    pub reused: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrOutcome {
    pub result: AsrResult,
    pub usage: Option<AsrUsage>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AsrTaskState {
    Waiting,
    Processing,
    Completed(AsrResult),
    /// 服务端给的失败说明原文。
    Failed(String),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrTaskStatus {
    pub state: AsrTaskState,
    pub usage: Option<AsrUsage>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrCancelOutcome {
    Cancelled,
    /// 服务端已开始识别，取消不了（只在排队中能取消）。
    AlreadyProcessing,
}
