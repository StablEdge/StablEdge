use super::{generated_protocol, layout};
use path_rules::*;
// 与 global worker 清单共用的相对路径规则（按 `/` 逐段校验）。
pub(crate) use path_rules::safe_relative_str;
#[cfg(test)]
use std::path::Path;
use topbar_types::default_topbar_refresh_seconds;

mod chat_chip_types;
mod credential_types;
mod crypto;
mod limits;
mod manifest_types;
mod path_rules;
mod permission_allowlist;
pub(crate) mod permission_scope;
mod reserved_names;
mod starter_types;
mod surface_types;
mod topbar_types;
mod types;
mod validate;
mod validate_oauth_relay;
mod validate_v3;
mod validate_v3_channels;
mod validate_v3_chat_chips;
mod validate_v3_editor_surfaces;
mod validate_v3_host_only;
mod validate_v3_starter;
mod validate_v3_surfaces;
mod validate_v3_window_launch;
mod validate_v3_window_web;

pub mod ai_runtime;

#[allow(unused_imports)]
pub use chat_chip_types::{
    PluginChatChipContent, PluginChatChipContribution, PluginChatChipOpen, PluginChatChipOpenKind,
    PluginI18nChatChip,
};
#[allow(unused_imports)]
pub use credential_types::{
    PluginCredentialInjection, PluginCredentialKind, PluginCredentialLocation,
    PluginCredentialManifest, PluginOAuthCallbackMode, PluginOAuthClientAuth, PluginOAuthManifest,
    PluginOAuthResponseMapping, PluginOAuthTokenMethod, PluginOAuthTokenRequestEncoding,
};
pub(crate) use limits::{
    CHAT_CHIP_FILES_TOTAL_MAX_BYTES, CHAT_CHIP_FILE_MAX_BYTES, CHAT_CHIP_ICON_MAX_BYTES,
    MAX_CHAT_CHIP_FILES, MAX_CHAT_CHIP_LABEL_CHARS, MAX_CHAT_CHIP_REF_CHARS,
    MAX_CHAT_CHIP_TEXT_CHARS,
};
pub(crate) use limits::{
    DEFAULT_STARTER_REFRESH_SECONDS, MAX_STARTER_CARDS, MIN_STARTER_REFRESH_SECONDS,
};
pub(crate) use limits::{MIN_FRAMED_WINDOW_DIMENSION, MIN_FRAMELESS_WINDOW_DIMENSION};
#[cfg(test)]
pub(crate) use limits::{STARTER_VIEW_DEFAULT_HEIGHT, STARTER_VIEW_DEFAULT_WIDTH};
#[allow(unused_imports)]
pub use manifest_types::{
    ManifestError, PluginI18n, PluginI18nLanguage, PluginI18nWorkspaceTitle, PluginIcon,
    PluginManifest, PluginPermissionScope, PluginRequestedPermission, PluginRequiredService,
    PluginUiManifest, PluginUiTheme,
};
#[allow(unused_imports)]
pub use starter_types::{
    PluginI18nStarterCard, PluginStarterAction, PluginStarterBackground,
    PluginStarterBackgroundLayer, PluginStarterBackgroundPosition, PluginStarterCardContribution,
    PluginStarterCardView, PluginStarterGradient, PluginStarterProviderContribution,
};
#[allow(unused_imports)]
pub use surface_types::{
    PluginEditorContribution, PluginEditorMode, PluginEditorPriority, PluginPageContribution,
    PluginProfileItemContribution, PluginProfileMenuItem, PluginSurfaceKind, PluginSurfaceRef,
    PluginWindowAnchor, PluginWindowChrome, PluginWindowContent, PluginWindowContribution,
    PluginWindowLaunch, PluginWindowLayout, PluginWindowPosition, PluginWindowSize,
    PluginWindowWebContent, PluginWindowWebKind,
};
#[allow(unused_imports)]
pub use topbar_types::{PluginTopbarContribution, PluginTopbarSide};
#[allow(unused_imports)]
pub use types::{
    PluginAgentIntegration, PluginContributions, PluginEventChannelKind,
    PluginEventChannelManifest, PluginKnowledgeProviderContribution, PluginResourceContribution,
    PluginSkillContribution, PluginTriggerCatchUp, PluginTriggerKind, PluginTriggerManifest,
    PluginWorkerActivation, PluginWorkerExecutionPolicy, PluginWorkerIsolation,
    PluginWorkerManifest, PluginWorkerResourceLimits, PluginWorkspaceCaptureProvider,
    PluginWorkspaceDrops, PluginWorkspaceManifest, PluginWorkspacePlacement, ResourceLimits,
};
// 只有测试夹具要从外面取（拼当前平台能装的清单）；运行代码都经 `supports_current_platform`。
#[cfg(test)]
pub(crate) use validate::current_platform;
pub(crate) use validate_v3_chat_chips::{
    chat_chip_ids, valid_chat_chip_resource_path, valid_chat_chip_text,
};
pub(crate) use validate_v3_starter::{
    valid_starter_background, valid_starter_card_body, valid_starter_image_path, valid_starter_view,
};

#[cfg(test)]
mod path_rules_tests;
#[cfg(test)]
mod reserved_confirm_id_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_chat_chips;
#[cfg(test)]
mod tests_display;
#[cfg(test)]
mod tests_drops;
#[cfg(test)]
mod tests_host_only;
#[cfg(test)]
mod tests_oauth_relay;
#[cfg(test)]
mod tests_open;
#[cfg(all(test, target_os = "linux"))]
mod tests_path_rules_linux;
#[cfg(test)]
pub(crate) mod tests_platforms;
#[cfg(test)]
mod tests_reserved_id;
#[cfg(test)]
mod tests_starter;
#[cfg(test)]
mod tests_starter_view;
#[cfg(test)]
mod tests_surfaces;
#[cfg(test)]
mod tests_surfaces_window;
#[cfg(test)]
mod tests_ui_signing;
#[cfg(test)]
mod tests_ui_theme;
#[cfg(test)]
mod tests_window_launch;
#[cfg(test)]
mod tests_window_web;
