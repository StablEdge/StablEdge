//! 模型能力声明里的 `features`，以及按能力挑模型。
//!
//! 只看声明，不看模型名或供应商：要区分说话人就找 `diarization` 为真的模型，要时间戳就找
//! `segment_timestamps` 为真的模型；没声明的一律按不支持。

use super::types::{AsrCapability, AsrMode, AsrModelInfo};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AsrFeatures {
    /// 能区分说话人。
    pub diarization: bool,
    /// 能给逐句的起止时间。
    pub segment_timestamps: bool,
}

impl AsrFeatures {
    /// 本声明覆盖 `needed` 里要求的每一项。
    pub fn covers(self, needed: AsrFeatures) -> bool {
        (!needed.diarization || self.diarization)
            && (!needed.segment_timestamps || self.segment_timestamps)
    }
}

impl AsrCapability {
    /// 支持 `mode` 且能力声明覆盖 `needed` 的模型：默认模型合适就用它，否则取第一个合适的。
    /// 能力关闭、或服务没有声明这个模式时为 `None`。
    pub fn model_with(&self, mode: AsrMode, needed: AsrFeatures) -> Option<&AsrModelInfo> {
        if !self.enabled || !self.modes.contains(&mode) {
            return None;
        }
        let fits =
            |info: &&AsrModelInfo| info.modes.contains(&mode) && info.features.covers(needed);
        self.default_model
            .as_deref()
            .and_then(|name| self.models.iter().find(|info| info.model == name))
            .filter(fits)
            .or_else(|| self.models.iter().find(fits))
    }

    /// 有没有任何模型声明了这些能力（不看模式）；用来区分「能力没有」和「模式组合不支持」。
    pub fn declares(&self, needed: AsrFeatures) -> bool {
        self.enabled && self.models.iter().any(|info| info.features.covers(needed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asr_client::parse::capability;

    const DIARIZATION: AsrFeatures = AsrFeatures {
        diarization: true,
        segment_timestamps: false,
    };
    const TIMESTAMPS: AsrFeatures = AsrFeatures {
        diarization: false,
        segment_timestamps: true,
    };

    #[test]
    fn models_are_chosen_by_declared_features_not_by_name() {
        let body = br#"{"enabled": true, "modes": ["text", "text-spk", "text-spk-time"],
            "default_model": "plain",
            "models": [
                {"model": "plain", "modes": ["text", "text-spk"]},
                {"model": "spk", "modes": ["text", "text-spk", "text-spk-time"],
                 "features": {"diarization": true, "segment_timestamps": true}}
            ]}"#;
        let capability = capability(body).unwrap();
        let none = AsrFeatures::default();
        assert_eq!(
            capability.model_with(AsrMode::Text, none).unwrap().model,
            "plain"
        );
        // 默认模型的 modes 里有 text-spk，但没声明 diarization，不能选。
        assert_eq!(
            capability
                .model_with(AsrMode::TextSpk, DIARIZATION)
                .unwrap()
                .model,
            "spk"
        );
        assert!(capability
            .model_with(AsrMode::TextSpkTime, TIMESTAMPS)
            .is_some_and(|model| model.model == "spk"));
        assert!(capability.declares(DIARIZATION));
        assert!(capability.declares(TIMESTAMPS));
    }

    #[test]
    fn missing_features_mean_unsupported() {
        let body = br#"{"enabled": true, "modes": ["text", "text-spk"],
            "models": [{"model": "a", "modes": ["text", "text-spk"]}]}"#;
        let capability = capability(body).unwrap();
        assert_eq!(capability.models[0].features, AsrFeatures::default());
        assert!(capability
            .model_with(AsrMode::TextSpk, DIARIZATION)
            .is_none());
        assert!(!capability.declares(DIARIZATION));
        let off = capability_off();
        assert!(!off.declares(AsrFeatures::default()));
    }

    fn capability_off() -> AsrCapability {
        capability(br#"{"enabled": false, "reason": "disabled"}"#).unwrap()
    }
}
