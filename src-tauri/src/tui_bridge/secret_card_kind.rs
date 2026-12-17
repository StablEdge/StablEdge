//! 终端能处理的密钥 / 授权卡种类与标记（对照 `ask_user_tool.py` 的 `_ACK_ONLY_MARKERS`、
//! `mobile::secret_input_exec` 的标记常量与对齐稿 t1b §3.1）。标记是 sidecar 认的线上值，只增不改。

/// 卡片种类（`input_kind`）。
pub(super) mod input_kinds {
    pub const CREDENTIAL: &str = "credential";
    pub const SECRET_ENV: &str = "secret_env";
    pub const SECRET_ENV_DELETE: &str = "secret_env_delete";
    pub const SECRET_ENV_TOKEN_GRANT: &str = "secret_env_token_grant";
    pub const SECRET_ENV_REMOTE_GRANT: &str = "secret_env_remote_grant";
    pub const PLUGIN_ACTIVATION: &str = "plugin_activation";
}

/// `question.secret_submit` 的 `action`。
pub(super) mod actions {
    pub const SAVE: &str = "save";
    pub const DELETE: &str = "delete";
    pub const ALLOW: &str = "allow";
    pub const DECLINE: &str = "decline";
    /// 只做组容量预检（D2），不了结。
    pub const CHECK_GROUP: &str = "check_group";
}

/// 作答标记。
pub(super) mod markers {
    pub const CREDENTIAL_SAVED: &str = "credential_saved";
    pub const CREDENTIAL_DECLINED: &str = "credential_declined";
    pub const SECRET_ENV_SAVED: &str = "secret_env_saved";
    pub const SECRET_ENV_DELETED: &str = "secret_env_deleted";
    pub const SECRET_ENV_GRANTED: &str = "secret_env_granted";
    pub const SECRET_ENV_DECLINED: &str = "secret_env_declined";
    pub const PLUGIN_ACTIVATED: &str = "plugin_activated";
    pub const PLUGIN_DECLINED: &str = "plugin_declined";
}

/// 「当前前端处理不了」标记（plan-c-caps，宿主能力 `question.unsupported_marker`）：登记题的
/// `turn.answer` 收口也放行它。
pub(super) const UNSUPPORTED_MARKER: &str = "frontend_unsupported";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Credential,
    SecretEnv,
    SecretEnvDelete,
    TokenGrant,
    RemoteGrant,
    PluginActivation,
}

impl Kind {
    pub fn parse(input_kind: &str) -> Option<Self> {
        Some(match input_kind {
            input_kinds::CREDENTIAL => Self::Credential,
            input_kinds::SECRET_ENV => Self::SecretEnv,
            input_kinds::SECRET_ENV_DELETE => Self::SecretEnvDelete,
            input_kinds::SECRET_ENV_TOKEN_GRANT => Self::TokenGrant,
            input_kinds::SECRET_ENV_REMOTE_GRANT => Self::RemoteGrant,
            input_kinds::PLUGIN_ACTIVATION => Self::PluginActivation,
            _ => return None,
        })
    }

    /// 除拒绝外这类卡唯一允许的动作。
    pub fn action(self) -> &'static str {
        match self {
            Self::Credential | Self::SecretEnv => actions::SAVE,
            Self::SecretEnvDelete => actions::DELETE,
            Self::TokenGrant | Self::RemoteGrant | Self::PluginActivation => actions::ALLOW,
        }
    }

    pub fn success_marker(self) -> &'static str {
        match self {
            Self::Credential => markers::CREDENTIAL_SAVED,
            Self::SecretEnv => markers::SECRET_ENV_SAVED,
            Self::SecretEnvDelete => markers::SECRET_ENV_DELETED,
            Self::TokenGrant | Self::RemoteGrant => markers::SECRET_ENV_GRANTED,
            Self::PluginActivation => markers::PLUGIN_ACTIVATED,
        }
    }

    pub fn decline_marker(self) -> &'static str {
        match self {
            Self::Credential => markers::CREDENTIAL_DECLINED,
            Self::PluginActivation => markers::PLUGIN_DECLINED,
            _ => markers::SECRET_ENV_DECLINED,
        }
    }
}
