use serde::{Deserialize, Serialize};

pub const TRUST_OFFICIAL: &str = "official_signed";
pub const TRUST_USER_APPROVED_UNSIGNED: &str = "user_approved_unsigned";
pub const TRUST_BUILTIN: &str = "builtin_bundled";

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct PluginInstallAttribution {
    pub user_id: String,
    pub device_id: String,
}

impl PluginInstallAttribution {
    pub fn new(user_id: String, device_id: String) -> Self {
        Self { user_id, device_id }
    }
}

pub fn trust_level_for_source(source: super::installer::InstallSource) -> &'static str {
    match source {
        super::installer::InstallSource::Official => TRUST_OFFICIAL,
        super::installer::InstallSource::Developer => TRUST_USER_APPROVED_UNSIGNED,
        super::installer::InstallSource::Builtin => TRUST_BUILTIN,
    }
}
