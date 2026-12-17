use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginPackResult {
    pub package_path: String,
    pub plugin_id: String,
    pub version: String,
    pub package_sha256: String,
}
