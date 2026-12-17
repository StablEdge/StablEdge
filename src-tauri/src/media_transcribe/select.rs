//! 按开关挑识别模式和模型：只看能力声明里的 `modes` 和 `features`，不认模型名或供应商。
//!
//! | 要说话人 | 要时间 | 依次尝试的模式（要求的能力） |
//! |---|---|---|
//! | 否 | 否 | text |
//! | 是 | 否 | text-spk、text-spk-time（diarization） |
//! | 否 | 是 | text-spk-time（segment_timestamps；识别完由宿主丢掉说话人） |
//! | 是 | 是 | text-spk-time（diarization + segment_timestamps） |
//!
//! 没有「只带时间」的模式：上游的时间戳和说话人出自同一条流水线，计费按时长，和只转文字一样。
//!
//! 都选不上时：没有任何模型声明 diarization → 不支持说话人；没有任何模型声明
//! segment_timestamps → 不支持时间戳；单项都有但没有一个模型同时满足 → 模式不支持。

use super::error::JobError;
use crate::asr_client::{AsrCapability, AsrFeatures, AsrMode, AsrModelInfo};

/// 选中的模式与模型。
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Selection<'a> {
    pub mode: AsrMode,
    pub model: &'a AsrModelInfo,
    /// 为了时间戳用了带说话人的模式，识别完由宿主丢掉说话人（结果里会说明）。
    pub drops_speakers: bool,
}

/// 依次尝试的模式；第二项为真表示识别完要丢掉说话人。
fn candidates(speakers: bool, times: bool) -> &'static [(AsrMode, bool)] {
    match (speakers, times) {
        (false, false) => &[(AsrMode::Text, false)],
        (true, false) => &[(AsrMode::TextSpk, false), (AsrMode::TextSpkTime, false)],
        (false, true) => &[(AsrMode::TextSpkTime, true)],
        (true, true) => &[(AsrMode::TextSpkTime, false)],
    }
}

pub(crate) fn select(
    capability: &AsrCapability,
    speakers: bool,
    times: bool,
) -> Result<Selection<'_>, JobError> {
    if !capability.enabled {
        // 能力关闭时 `require` 一定失败，失败原因就是「未开通」的原因码。
        if let Err(reason) = capability.require(AsrMode::Text) {
            return Err(JobError::disabled(&reason));
        }
    }
    let needed = AsrFeatures {
        diarization: speakers,
        segment_timestamps: times,
    };
    let found = candidates(speakers, times)
        .iter()
        .find_map(|&(mode, drops_speakers)| {
            capability.model_with(mode, needed).map(|model| Selection {
                mode,
                model,
                drops_speakers,
            })
        });
    if let Some(selection) = found {
        return Ok(selection);
    }
    let diarization = AsrFeatures {
        diarization: true,
        segment_timestamps: false,
    };
    let timestamps = AsrFeatures {
        diarization: false,
        segment_timestamps: true,
    };
    if speakers && !capability.declares(diarization) {
        return Err(JobError::diarization_unsupported());
    }
    if times && !capability.declares(timestamps) {
        return Err(JobError::timestamps_unsupported());
    }
    Err(JobError::mode_unsupported(speakers, times))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media_transcribe::codes;

    /// 只用 `pub` 的解析入口造能力声明：走真实的 JSON 结构。
    fn capability(models: &str, modes: &str) -> AsrCapability {
        let body = format!(r#"{{"enabled":true,"modes":[{modes}],"models":[{models}]}}"#);
        crate::asr_client::parse_capability_for_tests(body.as_bytes())
    }

    const ALL_MODES: &str = r#""text","text-spk","text-spk-time""#;

    #[test]
    fn plain_text_needs_no_features() {
        let cap = capability(r#"{"model":"a","modes":["text"]}"#, r#""text""#);
        let chosen = select(&cap, false, false).unwrap();
        assert_eq!(
            (chosen.mode, chosen.model.model.as_str()),
            (AsrMode::Text, "a")
        );
        assert!(!chosen.drops_speakers);
    }

    #[test]
    fn speakers_without_declared_diarization_fail_before_upload() {
        // modes 里有 text-spk 也不算：只认 features 声明。
        let cap = capability(
            r#"{"model":"a","modes":["text","text-spk"]}"#,
            r#""text","text-spk""#,
        );
        let error = select(&cap, true, false).unwrap_err();
        assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED);
        let error = select(&cap, false, true).unwrap_err();
        assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED);
    }

    #[test]
    fn timestamps_only_use_the_speaker_pipeline_and_drop_speakers() {
        let both = r#"{"model":"spk","modes":["text-spk-time"],
            "features":{"diarization":true,"segment_timestamps":true}}"#;
        let cap = capability(both, ALL_MODES);
        let chosen = select(&cap, false, true).unwrap();
        assert_eq!(chosen.mode, AsrMode::TextSpkTime);
        assert!(chosen.drops_speakers);
        let chosen = select(&cap, true, true).unwrap();
        assert_eq!(chosen.mode, AsrMode::TextSpkTime);
        assert!(!chosen.drops_speakers);
    }

    #[test]
    fn features_split_across_models_are_a_mode_mismatch() {
        let models = r#"{"model":"d","modes":["text-spk"],"features":{"diarization":true}},
            {"model":"t","modes":["text-spk-time"],"features":{"segment_timestamps":true}}"#;
        let cap = capability(models, ALL_MODES);
        assert_eq!(select(&cap, true, false).unwrap().model.model, "d");
        assert_eq!(select(&cap, false, true).unwrap().model.model, "t");
        let error = select(&cap, true, true).unwrap_err();
        assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_MODE_UNSUPPORTED);
    }

    #[test]
    fn disabled_capability_reports_not_enabled() {
        let off = crate::asr_client::parse_capability_for_tests(
            br#"{"enabled":false,"reason":"disabled"}"#,
        );
        let error = select(&off, true, true).unwrap_err();
        assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_DISABLED);
    }
}
