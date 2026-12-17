use crate::plugin::registry::PluginRecord;

pub type PluginList = Vec<PluginRecord>;

/// 插件数据目录的占用概览。
///
/// `data_root` 是 Host 私有目录，只回给宿主自己的 UI 用于展示与「在文件管理器
/// 中打开」；不下发给 Sidecar，也不进插件 iframe。
#[derive(serde::Serialize, specta::Type)]
pub struct PluginStorageOverview {
    pub data_root: String,
    pub total_bytes: u64,
    pub plugins: Vec<PluginStorageEntry>,
}

#[derive(serde::Serialize, specta::Type)]
pub struct PluginStorageEntry {
    pub plugin_id: String,
    pub bytes: u64,
}
