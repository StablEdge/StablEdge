//! `voice_asr_capability`：前端据此决定显示还是禁用听写入口，以及设置页写什么不可用原因。
//!
//! 只看能力声明的 `enabled`（个人用户同样可用）。命令本身不报错：取不到租约、网络不通等
//! 一律折成 `reason`，界面只需要一个「能不能用、为什么不能用」。

use crate::asr_client::{
    AsrCapability, AsrClient, AsrError, AsrErrorKind, AsrMode, AsrUnavailableReason,
};
use crate::commands::error::CommandResult;
use crate::state::AppState;
use serde::Serialize;
use specta::Type;
use tauri::State;

/// 听写不可用的原因（`snake_case` 传给前端，前端按值取文案）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VoiceAsrUnavailableReason {
    /// 管理员关闭了语音转写。
    Disabled,
    /// 需要切换到企业身份。
    EnterpriseIdentityRequired,
    /// 服务端没有可用的转写模型。
    NoModels,
    /// 转写服务暂时不可用。
    UpstreamUnavailable,
    /// 没有登录或登录已失效（含需要改密）。
    NotSignedIn,
    /// 连不上服务。
    Unreachable,
    /// 其它原因。
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAsrCapability {
    pub available: bool,
    pub reason: Option<VoiceAsrUnavailableReason>,
}

impl VoiceAsrCapability {
    fn unavailable(reason: VoiceAsrUnavailableReason) -> Self {
        Self {
            available: false,
            reason: Some(reason),
        }
    }
}

/// 听写只用纯文本模式。
pub(crate) const DICTATION_MODE: AsrMode = AsrMode::Text;

fn from_declared(reason: Option<AsrUnavailableReason>) -> VoiceAsrUnavailableReason {
    match reason {
        Some(AsrUnavailableReason::Disabled) => VoiceAsrUnavailableReason::Disabled,
        Some(AsrUnavailableReason::EnterpriseIdentityRequired) => {
            VoiceAsrUnavailableReason::EnterpriseIdentityRequired
        }
        Some(AsrUnavailableReason::NoModels) => VoiceAsrUnavailableReason::NoModels,
        Some(AsrUnavailableReason::UpstreamUnavailable) => {
            VoiceAsrUnavailableReason::UpstreamUnavailable
        }
        Some(AsrUnavailableReason::Other) | None => VoiceAsrUnavailableReason::Other,
    }
}

pub(crate) fn from_capability(capability: &AsrCapability) -> VoiceAsrCapability {
    if capability.supports(DICTATION_MODE) {
        return VoiceAsrCapability {
            available: true,
            reason: None,
        };
    }
    // 声明为可用但没有模型支持纯文本，按「没有可用模型」处理。
    let reason = if capability.enabled {
        VoiceAsrUnavailableReason::NoModels
    } else {
        from_declared(capability.reason)
    };
    VoiceAsrCapability::unavailable(reason)
}

pub(crate) fn from_error(error: &AsrError) -> VoiceAsrCapability {
    let reason = match error.kind {
        AsrErrorKind::Unauthorized | AsrErrorKind::PasswordChangeRequired => {
            VoiceAsrUnavailableReason::NotSignedIn
        }
        AsrErrorKind::Network | AsrErrorKind::Timeout => VoiceAsrUnavailableReason::Unreachable,
        AsrErrorKind::Disabled => VoiceAsrUnavailableReason::Disabled,
        AsrErrorKind::EnterpriseIdentityRequired => {
            VoiceAsrUnavailableReason::EnterpriseIdentityRequired
        }
        AsrErrorKind::Unavailable => VoiceAsrUnavailableReason::UpstreamUnavailable,
        _ => VoiceAsrUnavailableReason::Other,
    };
    VoiceAsrCapability::unavailable(reason)
}

/// 查询听写是否可用。`refresh` 为 true 时跳过本机 60 秒缓存（设置页手动刷新、切换身份后）。
#[tauri::command]
#[specta::specta]
pub async fn voice_asr_capability(
    state: State<'_, AppState>,
    refresh: Option<bool>,
) -> CommandResult<VoiceAsrCapability> {
    let client = match AsrClient::from_state(&state).await {
        Ok(client) => client,
        Err(error) => return Ok(from_error(&error)),
    };
    Ok(match client.capability(refresh.unwrap_or(false)).await {
        Ok(capability) => from_capability(&capability),
        Err(error) => from_error(&error),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn declared(
        enabled: bool,
        reason: Option<AsrUnavailableReason>,
        modes: Vec<AsrMode>,
    ) -> AsrCapability {
        AsrCapability {
            enabled,
            reason,
            modes: modes.clone(),
            max_upload_bytes: 0,
            default_model: None,
            models: vec![crate::asr_client::AsrModelInfo {
                model: "m".into(),
                modes,
                capabilities: Vec::new(),
                timeout_seconds: None,
                constraints: Default::default(),
                features: Default::default(),
            }],
        }
    }

    #[test]
    fn declared_capability_maps_to_availability() {
        let ok = from_capability(&declared(true, None, vec![AsrMode::Text]));
        assert_eq!(
            ok,
            VoiceAsrCapability {
                available: true,
                reason: None
            }
        );
        let no_text = from_capability(&declared(true, None, vec![AsrMode::TextSpk]));
        assert_eq!(no_text.reason, Some(VoiceAsrUnavailableReason::NoModels));
        let off = from_capability(&declared(
            false,
            Some(AsrUnavailableReason::Disabled),
            Vec::new(),
        ));
        assert_eq!(
            off,
            VoiceAsrCapability::unavailable(VoiceAsrUnavailableReason::Disabled)
        );
        let other = from_capability(&declared(false, None, Vec::new()));
        assert_eq!(other.reason, Some(VoiceAsrUnavailableReason::Other));
    }

    #[test]
    fn errors_fold_into_reasons() {
        let reason = |kind| from_error(&AsrError::new(kind, "x")).reason.unwrap();
        assert_eq!(
            reason(AsrErrorKind::Unauthorized),
            VoiceAsrUnavailableReason::NotSignedIn
        );
        assert_eq!(
            reason(AsrErrorKind::PasswordChangeRequired),
            VoiceAsrUnavailableReason::NotSignedIn
        );
        assert_eq!(
            reason(AsrErrorKind::Network),
            VoiceAsrUnavailableReason::Unreachable
        );
        assert_eq!(
            reason(AsrErrorKind::Protocol),
            VoiceAsrUnavailableReason::Other
        );
    }

    #[test]
    fn reasons_serialize_as_snake_case() {
        let encoded = serde_json::to_string(&VoiceAsrCapability::unavailable(
            VoiceAsrUnavailableReason::EnterpriseIdentityRequired,
        ))
        .unwrap();
        assert_eq!(
            encoded,
            r#"{"available":false,"reason":"enterprise_identity_required"}"#
        );
    }
}
